import { gitOutput } from "../workspace/workspace-git.ts";

/** 只比较固定提交；证据不可用不影响报告保存。 */
export async function deliveryEvidence(cwd: string, base: string | null, signal: AbortSignal) {
	const git = (args: string[]) => gitOutput(cwd, args, signal);
	const evidence = { head: null as string | null, commits: [] as string[], diffstat: "", evidenceAvailable: false, truncated: false };
	try {
		const head = (await git(["rev-parse", "--verify", "HEAD"])).trim(); evidence.head = head;
		if (!base || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(base)) return evidence;
		await git(["merge-base", "--is-ancestor", base, head]);
		const [log, stat] = await Promise.all([git(["log", "-51", "--oneline", `${base}..${head}`, "--"]), git(["diff", "--stat", base, head, "--"])]);
		const lines = log.trimEnd().split("\n").filter(Boolean);
		evidence.commits = lines.slice(0, 50).map(line => line.slice(0, 256)); evidence.diffstat = stat.slice(0, 4096);
		evidence.truncated = lines.length > 50 || lines.some(line => line.length > 256) || stat.length > 4096; evidence.evidenceAvailable = true;
	} catch { signal.throwIfAborted(); }
	return evidence;
}
