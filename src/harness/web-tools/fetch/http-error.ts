import type { WebFetchErrorCode } from "../core/types.ts";

/** 仅传播 HTTP 诊断，不携带网络层的 URL、响应预览或认证信息。 */
export class HttpRequestError extends Error {
	readonly details: { status: "failed"; error: { code: WebFetchErrorCode; message: string }; http_status?: number };

	constructor(code: WebFetchErrorCode, message: string, status?: number) {
		super(`${code}: ${message}`);
		this.details = { status: "failed", error: { code, message }, ...(status === undefined ? {} : { http_status: status }) };
	}
}
