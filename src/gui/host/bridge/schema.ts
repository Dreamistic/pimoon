import { Type, type Static } from "typebox";
import { compileSchemaValidator } from "../../../harness/schema-validator.ts";
import type { GuiDialog } from "../../shared/protocol/state.ts";

const object = <T extends import("typebox").TProperties>(properties: T) => Type.Object(properties, { additionalProperties: false });
const text = Type.String({ minLength: 1, maxLength: 64000 });
const items = Type.Array(text, { maxItems: 200 });
const kind = Type.Union([Type.Literal("implement"), Type.Literal("review"), Type.Literal("research")]);
export const briefSchema = object({ goal: text, acceptance: items, constraints: items, kind: Type.Optional(kind), docs: Type.Optional(items) });
const model = Type.Optional(Type.String({ minLength: 1, maxLength: 1024 }));
const thinking = Type.Optional(Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]));
export const submitSchema = object({ model, thinking, cwd: Type.String({ minLength: 1, maxLength: 4096 }), ...briefSchema.properties, title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })) });
export const messageSchema = object({ text });
export const reviewSchema = object({ verdict: Type.Union([Type.Literal("accepted"), Type.Literal("rejected")]), feedback: Type.Optional(text) });
export const dialogSchema = object({ value: Type.Union([Type.String({ maxLength: 64000 }), Type.Null()]), feedback: Type.Optional(Type.String({ maxLength: 2000 })),
	answers: Type.Optional(Type.Record(Type.String({ pattern: "^[a-z][a-z0-9_-]{0,39}$" }), Type.Union([Type.Boolean(), Type.String({ maxLength: 160 })]), { maxProperties: 32 })) });
export const deliverySchema = object({ summary: text, changes: items, verification: items, unverified: items, objections: items });
const nullableText = Type.Union([Type.String({ maxLength: 64000 }), Type.Null()]);
const baseline = object({ head: nullableText, dirty: Type.Boolean() });
const round = Type.Integer({ minimum: 1 });
const legacyDelivery = object({ ...deliverySchema.properties, head: nullableText, at: text });
const deliveryRecord = object({ ...legacyDelivery.properties, model, thinking: Type.Optional(text), id: text, round, base: baseline,
	commits: items, diffstat: Type.String(), truncated: Type.Boolean(), evidenceAvailable: Type.Boolean() });
const verdictRecord = object({ ...reviewSchema.properties, at: text });
const legacyTask = object({ id: text, sessionFile: text, cwd: text, repository: text, createdAt: text, brief: briefSchema, base: baseline,
	delivery: Type.Union([legacyDelivery, Type.Null()]), verdict: Type.Union([verdictRecord, Type.Null()]), cancelled: Type.Boolean(), lastError: nullableText,
	history: Type.Array(object({ delivery: legacyDelivery, feedback: text, at: text })),
});
const taskSchema = object({ ...legacyTask.properties, model, thinking: Type.Optional(text), round, roundBase: baseline, queued: Type.Boolean(),
	delivery: Type.Union([deliveryRecord, Type.Null()]), history: Type.Array(object({ delivery: deliveryRecord, model, thinking: Type.Optional(text), nextThinking: thinking, nextModel: model, verdict: reviewSchema.properties.verdict, feedback: Type.String(), at: text })),
});
export const tasksSchema = Type.Array(taskSchema, { maxItems: 10000 });
export const parseLegacy = parseBridge<Static<typeof legacyTask>[]>(Type.Array(legacyTask, { maxItems: 10000 }));
const sendSchema = object({ model, thinking, text: Type.Optional(text), expectedDeliveryId: Type.Optional(text), verdict: Type.Optional(reviewSchema.properties.verdict) });
export const parseSend = parseBridge<Static<typeof sendSchema>>(sendSchema);
export type BridgeTask = Static<typeof taskSchema>;
export type BridgeSubmit = Static<typeof submitSchema>;
export type BridgeDelivery = Static<typeof deliverySchema>;
export type BridgeReview = Static<typeof reviewSchema>;
export type BridgeDialogReply = Static<typeof dialogSchema>;
export type BridgeState = "queued" | "lost" | "accepted" | "cancelled" | "running" | "waiting" | "delivered" | "stalled";
export type BridgeTaskView = BridgeTask & { state: BridgeState; dialogs: GuiDialog[]; lastAssistant?: string; lastMessageId?: string };
export class BridgeError extends Error {
	constructor(readonly status: number, message: string, readonly taskId?: string) { super(message); this.name = "BridgeError"; }
}
export function parseBridge<T>(schema: object): (value: unknown) => T {
	const validate = compileSchemaValidator(schema);
	return value => { if (!validate(value)) throw new BridgeError(400, "无效桥接参数。"); return value as T; };
}
export const parseSubmit = parseBridge<BridgeSubmit>(submitSchema);
export const parseMessage = parseBridge<Static<typeof messageSchema>>(messageSchema);
export const parseReview = parseBridge<BridgeReview & Pick<BridgeSubmit, "model" | "thinking">>(object({ ...reviewSchema.properties, model, thinking }));
export const parseDialog = parseBridge<BridgeDialogReply>(dialogSchema);
export const parseDelivery = parseBridge<BridgeDelivery>(deliverySchema);
