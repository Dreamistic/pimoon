import { fields } from "../../telemetry/projection.ts";
import type { ToolTelemetry } from "../../telemetry/types.ts";
import type { HttpRequestError } from "../fetch/http-error.ts";
import type { HttpInput, HttpResult } from "../fetch/http-function.ts";

export type HttpDetails = HttpResult | HttpRequestError["details"];

export const httpTelemetry = {
	input({ mode }) {
		return { fields: fields({ input_mode: mode === undefined ? "text" : ["download", "probe", "text"].includes(mode) ? mode : undefined }) };
	},
	result(_input, details) {
		return { fields: details.status === "failed"
			? fields({ status: "failed", error_code: details.error.code, http_status: details.http_status })
			: fields({ status: "success", http_status: details.status, response_bytes: details.bytes }) };
	},
} satisfies ToolTelemetry<HttpInput, HttpDetails>;
