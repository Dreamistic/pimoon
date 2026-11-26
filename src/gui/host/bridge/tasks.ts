import path from "node:path";
import { mkdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import { pimoonCodexProvider } from "../../../pimoon/codex-models.ts";
import type { GuiHost } from "../host.ts";
import type { GuiClient } from "../client.ts";
import { MutationQueue } from "../../../harness/filesystem/platform/node/mutation-queue.ts";
import { gitRoot, gitOutput, runGit } from "../workspace/workspace-git.ts";
import { deliveryEvidence } from "./evidence.ts";
import { BridgeStore } from "./store.ts";
import { missing } from "./files.ts";
import { BridgeEvents } from "./events.ts";
import { taskSnapshot } from "./snapshot.ts";
import { BridgeError, parseSubmit, parseMessage, parseSend, parseReview, parseDialog, parseDelivery, type BridgeTask } from "./schema.ts";

const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
const settings = (model?: string, thinking?: string) => ({ ...(model ? { model } : {}), ...(thinking ? { thinking } : {}) });
const finished = (state: string) => ["lost", "accepted", "cancelled"].includes(state);
async function modelRuntime(signal: AbortSignal) {
	const runtime = await ModelRuntime.create({ allowModelNetwork: false, signal });
	runtime.registerNativeProvider(pimoonCodexProvider());
	return runtime;
}
const available = (runtime: ModelRuntime) => runtime.getModels().filter(m => runtime.hasConfiguredAuth(m.provider)).map(m => ({ id: `${m.provider}/${m.id}`, name: m.name }));
async function checkedModel(input: string, signal: AbortSignal, thinking?: string): Promise<string> {
	const runtime = await modelRuntime(signal), models = runtime.getModels();
	const exact = models.find(m => `${m.provider}/${m.id}` === input);
	const matches = exact ? [exact] : models.filter(m => m.id === input);
	const model = matches[0];
	if (!model) throw new BridgeError(400, `模型不存在：${input}；可用：${available(runtime).map(m => m.id).join(", ")}`);
	if (matches.length !== 1) throw new BridgeError(400, `模型 ID 不唯一，请指定 provider/id：${input}`);
	if (!runtime.hasConfiguredAuth(model.provider)) throw new BridgeError(400, `模型服务未配置凭据：${model.provider}`);
	if (thinking && !getSupportedThinkingLevels(model).some(level => level === thinking)) throw new BridgeError(400, `模型不支持思考档位 ${thinking}：${input}`);
	return `${model.provider}/${model.id}`;
}
export class BridgeTasks {
	readonly events = new BridgeEvents();
	readonly store: BridgeStore;
	private readonly client: GuiClient;
	private readonly mutations = new MutationQueue();
	private readonly lifetime = new AbortController();
	private readonly background = new Set<Promise<void>>();
	private readonly fingerprints = new Map<string, string>();
	private readonly inFlight = new Map<string, number>();
	private lastPoll = 0;
	private closed = false;
	constructor(private readonly host: GuiHost, readonly directory: string) {
		this.store = new BridgeStore(directory);
		this.client = host.createClient(undefined, "delegate");
	}
	async load(): Promise<void> { await this.store.load(); for (const task of this.store.tasks) this.changed(task.id); }
	changed(id: string): void { if (this.store.tasks.some(task => task.id === id)) this.events.changed(id); }
	suppressNotification(id: string): boolean { return !this.closed && this.lastPoll > 0 && Date.now() - this.lastPoll < 60000 && this.store.tasks.some(task => task.id === id); }
	private assertOpen(): void { if (this.closed) throw new BridgeError(503, "桥接已关闭。"); }
	private record(id: string): BridgeTask {
		const task = this.store.tasks.find(task => task.id === id);
		if (!task) throw new BridgeError(404, "委派任务不存在。");
		return task;
	}
	private serial<T>(operation: () => Promise<T>): Promise<T> {
		return this.mutations.run(this.directory, this.lifetime.signal, async () => { this.assertOpen(); return operation(); });
	}
	async models() { this.assertOpen(); return available(await modelRuntime(this.lifetime.signal)); }
	async get(id: string) { this.assertOpen(); return taskSnapshot(this.record(id), this.host.sessions.get(id)); }
	async list() { this.assertOpen(); return Promise.all(this.store.tasks.map(task => taskSnapshot(task, this.host.sessions.get(task.id)))); }
	polled(): void { this.lastPoll = Date.now(); }
	private async refresh(): Promise<void> {
		for (const task of await this.list()) {
			const fingerprint = JSON.stringify([task.state, task.dialogs, task.delivery, task.verdict, task.lastError, task.lastMessageId]);
			if (this.fingerprints.get(task.id) !== fingerprint) { this.fingerprints.set(task.id, fingerprint); this.changed(task.id); }
		}
	}
	async poll(after: number, wait: number, signal: AbortSignal) {
		this.polled(); if (this.store.tasks.some(t => t.queued && !t.cancelled)) await this.resume();
		await this.refresh();
		await this.events.poll(after, wait, signal);
		await this.refresh();
		return this.events.poll(after, 0, signal);
	}
	private async head(cwd: string): Promise<string | null> {
		const value = await runGit(cwd, ["rev-parse", "--verify", "HEAD"], this.lifetime.signal);
		if (value.code === 0) return value.stdout.trim();
		if (value.code === 1 || value.code === 128) return null;
		throw new Error(value.stderr.trim());
	}
	submit(value: unknown) {
		const input = parseSubmit(value);
		return this.serial(async () => {
			if (!path.isAbsolute(input.cwd)) throw new BridgeError(400, "工作目录必须是绝对路径。");
			const cwd = await realpath(input.cwd);
			if (!(await stat(cwd)).isDirectory()) throw new BridgeError(400, "工作目录不是文件夹。");
			const root = await gitRoot(cwd, this.lifetime.signal), repository = root ? await realpath(root) : cwd;
			const model = input.model && await checkedModel(input.model, this.lifetime.signal, input.thinking);
			const manager = SessionManager.create(cwd);
			manager.appendSessionInfo(`delegate: ${input.title ?? input.goal.slice(0, 80)}`);
			const sessionFile = manager.getSessionFile(), header = manager.getHeader();
			if (!sessionFile || !header) throw new Error("无法创建委派会话。");
			// 普通空白会话不落盘；委派先保存有效头与名称，保证启动中崩溃也不会误判 lost。
			await mkdir(path.dirname(sessionFile), { recursive: true });
			await writeFile(sessionFile, [header, ...manager.getEntries()].map(entry => JSON.stringify(entry)).join("\n") + "\n", { flag: "wx", mode: 0o600 });
			const task: BridgeTask = { id: manager.getSessionId(), sessionFile, cwd, repository, createdAt: new Date().toISOString(),
				...(model ? { model } : {}), ...(input.thinking ? { thinking: input.thinking } : {}),
				brief: { goal: input.goal, acceptance: input.acceptance, constraints: input.constraints, kind: input.kind ?? "implement", docs: input.docs ?? [] },
				queued: true, round: 1, base: { head: null, dirty: false }, roundBase: { head: null, dirty: false },
				delivery: null, verdict: null, cancelled: false, history: [], lastError: null };
			try { await this.store.change(tasks => { tasks.push(task); }); }
			catch (error) { await unlink(sessionFile); throw error; }
			await this.advance();
			this.changed(task.id);
			return { id: task.id, state: this.record(task.id).queued ? "queued" : "running" };
		});
	}
	resume() { return this.serial(() => this.advance()); }
	private async sessionExists(file: string) {
		try { return (await stat(file)).isFile(); } catch (error) { if (!missing(error)) throw error; return false; }
	}
	private async advance(): Promise<void> {
		if (!this.store.tasks.some(task => task.queued && !task.cancelled)) return;
		const occupied = new Set<string>();
		for (const task of this.store.tasks) {
			if (task.queued) continue;
			const session = this.host.sessions.get(task.id);
			const busy = this.inFlight.has(task.id) || (session && session.activity.state !== "idle");
			const ownsSlot = !task.cancelled && task.verdict?.verdict !== "accepted" && await this.sessionExists(task.sessionFile);
			if (busy || ownsSlot) occupied.add(key(task.repository));
		}
		for (const task of this.store.tasks) {
			if (!task.queued || task.cancelled || occupied.has(key(task.repository)) || (await this.get(task.id)).state === "lost") continue;
			occupied.add(key(task.repository));
			let baseline = task.base, failure: string | null = null;
			try { baseline = await this.baseline(task.repository); }
			catch (error) { this.lifetime.signal.throwIfAborted(); failure = String(error).slice(0, 2000); }
			await this.store.change(tasks => {
				const current = tasks.find(t => t.id === task.id);
				if (current) { current.base = current.roundBase = baseline; current.queued = false; current.lastError = failure; }
			});
			if (!failure) {
				try {
					this.host.register(SessionManager.open(task.sessionFile), { type: "session_start", reason: "new" });
					this.host.refresh(); this.launch(this.record(task.id), `Delegated task\n${JSON.stringify(task.brief)}`);
				} catch (error) {
					await this.store.change(tasks => { const current = tasks.find(t => t.id === task.id); if (current) current.lastError = String(error).slice(0, 2000); });
				}
			}
			this.changed(task.id);
		}
	}
	private async baseline(cwd: string) {
		const root = await gitRoot(cwd, this.lifetime.signal);
		if (!root) return { head: null, dirty: false };
		const [head, status] = await Promise.all([this.head(cwd), gitOutput(cwd, ["status", "--porcelain=v1"], this.lifetime.signal)]);
		return { head, dirty: !!status };
	}
	private launch(task: BridgeTask, text: string): void {
		// dispatch 等待整轮；HTTP 只等待入场与记录，错误异步写回同一任务。
		this.inFlight.set(task.id, (this.inFlight.get(task.id) ?? 0) + 1);
		const pending = (async () => {
			const session = this.host.sessions.get(task.id); if (!session) throw new Error("委派会话不存在。");
			const execution = await session.ensure(this.client.forSession(session));
			const { session: agent, services } = execution.runtime;
			const current = agent.model && `${agent.model.provider}/${agent.model.id}`;
			if (task.model && task.model !== current) {
				const model = services.modelRuntime.getModels().find(m => `${m.provider}/${m.id}` === task.model);
				if (!model) throw new Error(`模型不存在：${task.model}`);
				await agent.setModel(model, { persist: false });
			}
			if (task.thinking && task.thinking !== agent.thinkingLevel) {
				const level = agent.getAvailableThinkingLevels().find(level => level === task.thinking);
				if (!level) throw new Error(`模型不支持思考档位 ${task.thinking}`);
				agent.setThinkingLevel(level, { persist: false });
			}
			if (!task.model || !task.thinking) await this.store.change(tasks => {
				const record = tasks.find(t => t.id === task.id && t.round === task.round);
				if (record) { if (agent.model) record.model ??= `${agent.model.provider}/${agent.model.id}`; record.thinking ??= agent.thinkingLevel; }
			});
			// abort 无法撤回已等待启动的 Promise；恢复后必须再检查任务是否仍允许入场。
			if (this.closed || this.record(task.id).round !== task.round || this.record(task.id).cancelled || this.record(task.id).verdict?.verdict === "accepted") return;
			await this.client.dispatch({ action: "prompt", text, images: [], behavior: "steer" }, task.id);
			const last = execution.idle ? execution.runtime.session.messages.findLast(message => message.role === "assistant") : undefined;
			if (last?.role === "assistant" && last.stopReason === "error") throw new Error(last.errorMessage ?? "Model response failed.");
		})()
			.catch(async (error: unknown) => {
				await this.store.change(tasks => { const current = tasks.find(value => value.id === task.id); if (current?.round === task.round && !current.cancelled) current.lastError = (error instanceof Error ? error.message : String(error)).slice(0, 2000); });
			}).catch((error: unknown) => this.host.reportError(error))
			.finally(() => { this.background.delete(pending); this.changed(task.id);
				const left = (this.inFlight.get(task.id) ?? 1) - 1;
				if (left) this.inFlight.set(task.id, left); else this.inFlight.delete(task.id);
				if (!this.closed && this.record(task.id).cancelled) void this.resume().catch(error => this.host.reportError(error)); });
		this.background.add(pending);
	}
	private async live(id: string): Promise<BridgeTask> {
		const task = this.record(id), view = await this.get(id);
		if (task.queued || finished(view.state)) throw new BridgeError(409, "委派任务已结束或会话已丢失。", id);
		const session = this.host.sessions.get(id) ?? await this.host.openFile(task.sessionFile);
		if (session.id !== id) throw new BridgeError(409, "委派会话文件已被替换。", id);
		return task;
	}
	message(id: string, value: unknown): Promise<void> {
		const { text } = parseMessage(value);
		if (!text.trim() || /^\s*[!/]/u.test(text)) throw new BridgeError(400, "委派消息必须是普通文本，不能执行界面或 shell 命令。");
		return this.serial(async () => {
			const task = await this.live(id);
			if (task.delivery) throw new BridgeError(409, "请先验收或打回当前交付。", id);
			await this.store.change(tasks => { const current = tasks.find(value => value.id === id); if (current) current.lastError = null; });
			this.launch(task, text);
		});
	}
	async answer(id: string, dialogId: string, value: unknown): Promise<void> {
		const reply = parseDialog(value); this.assertOpen(); this.record(id);
		const session = this.host.sessions.get(id), dialog = session?.execution?.dialogs.list().find(dialog => dialog.id === dialogId);
		if (!dialog) throw new BridgeError(409, "对话框已结束，请重新查询任务。");
		if (dialog.kind === "secret" || dialog.kind === "editor") throw new BridgeError(403, "此对话框需要用户应答。");
		try { await this.client.dispatch({ action: "dialog", id: dialogId, ...reply }, id); }
		catch (error) {
			if (!session?.execution?.dialogs.list().some(dialog => dialog.id === dialogId)) throw new BridgeError(409, "对话框已结束，请重新查询任务。");
			throw new BridgeError(400, error instanceof Error ? error.message : String(error));
		}
	}
	review(id: string, value: unknown): Promise<void> {
		const input = parseReview(value);
		return this.transition(id, input.verdict, input.feedback, undefined, true, input.model, input.thinking);
	}
	send(id: string, value: unknown) {
		const { verdict, text, expectedDeliveryId, model, thinking } = parseSend(value);
		if (verdict && !expectedDeliveryId) throw new BridgeError(400, "裁决需要 expectedDeliveryId。");
		return this.transition(id, verdict, text, expectedDeliveryId, false, model, thinking);
	}
	private transition(id: string, verdict: "accepted" | "rejected" | undefined, text: string | undefined, expected: string | undefined, legacy: boolean, model?: string, thinking?: "low" | "medium" | "high") {
		if ((model || thinking) && !(verdict && text && (!legacy || verdict === "rejected"))) throw new BridgeError(400, "仅开启下一轮时可指定模型或思考档位。");
		if ((!verdict || verdict === "rejected") && !text?.trim()) throw new BridgeError(400, "缺少消息或打回意见。");
		if (text && (!text.trim() || (!legacy && /^\s*[!/]/u.test(text)))) throw new BridgeError(400, "需要普通文本。");
		return this.serial(async () => {
			const task = await this.live(id), delivery = task.delivery;
			if (expected && delivery?.id !== expected) throw new BridgeError(409, "交付 ID 已过期。", id);
			if (!verdict && text) { this.launch(task, text); return; }
			if (!verdict || !delivery || (await this.get(id)).state !== "delivered" || this.inFlight.has(id)) throw new BridgeError(409, "当前没有空闲的待验收交付。", id);
			const at = new Date().toISOString(), next = !!text && (!legacy || verdict === "rejected");
			const target = model ?? task.model;
			const nextModel = (model || thinking) && target ? await checkedModel(target, this.lifetime.signal, thinking ?? task.thinking) : undefined;
			const base = next ? await this.baseline(task.cwd) : task.roundBase;
			await this.store.change(tasks => {
				const current = tasks.find(t => t.id === id); if (!current) throw new BridgeError(404, "任务不存在。");
				current.history.push({ delivery, verdict, feedback: text ?? "", at, ...settings(delivery.model ?? current.model, delivery.thinking ?? current.thinking), ...(model && nextModel ? { nextModel } : {}), ...(thinking ? { nextThinking: thinking } : {}) });
				if (nextModel) current.model = nextModel;
				if (thinking) current.thinking = thinking;
				current.verdict = { verdict, ...(text ? { feedback: text } : {}), at };
				if (next) { current.delivery = null; current.verdict = null; current.lastError = null; current.round++; current.roundBase = base; }
			});
			if (next && text) this.launch(this.record(id), verdict === "rejected" ? `Delivery rejected. Address the review feedback:\n${text}` : text);
			else await this.advance();
			this.changed(id);
		});
	}
	cancel(id: string): Promise<void> {
		return this.serial(async () => {
			const task = this.record(id);
			if (task.verdict?.verdict === "accepted") throw new BridgeError(409, "已验收任务不能取消。", id);
			await this.store.change(tasks => { const current = tasks.find(value => value.id === id); if (current) current.cancelled = true; });
			if (this.host.sessions.get(id)?.execution) await this.client.dispatch({ action: "abort" }, id);
			await this.advance();
			this.changed(id);
		});
	}
	async recordDelivery(id: string, value: unknown): Promise<void> {
		const input = parseDelivery(value);
		const initial = this.record(id), round = initial.round;
		if (initial.queued || initial.cancelled || initial.delivery) throw new BridgeError(409, "本轮不能交付。");
		const evidence = await deliveryEvidence(initial.cwd, initial.roundBase.head, this.lifetime.signal);
		return this.serial(async () => {
			const task = await this.live(id);
			if (task.delivery || task.round !== round) throw new BridgeError(409, "本轮已有交付或已结束。");
			await this.store.change(tasks => { const current = tasks.find(value => value.id === id); if (!current) throw new BridgeError(404, "任务不存在。");
				const agent = this.host.sessions.get(id)?.execution?.runtime.session;
				if (agent?.model) current.model = `${agent.model.provider}/${agent.model.id}`;
				if (agent) current.thinking = agent.thinkingLevel;
				current.delivery = { ...input, ...evidence, ...settings(current.model, current.thinking), round, base: task.roundBase, id: `${id}:${round}`, at: new Date().toISOString() }; current.verdict = null; current.lastError = null; });
			this.changed(id);
		});
	}
	stop(): void { this.closed = true; this.lifetime.abort(); this.events.close(); }
	async close(): Promise<void> {
		this.stop();
		await this.mutations.run(this.directory, undefined, async () => {});
		await Promise.allSettled(this.store.tasks.filter(task => this.host.sessions.get(task.id)?.execution).map(task => this.client.dispatch({ action: "abort" }, task.id)));
		await Promise.allSettled([...this.background]);
		this.client.close(); this.mutations.dispose();
	}
}
