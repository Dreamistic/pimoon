export interface ProcessResult {
	exit_code: number | null;
	status: "exited" | "cancelled" | "timeout" | "spawn_error";
	stdout: string;
	stderr: string;
	truncated: boolean;
	duration_ms: number;
	decode_error?: string;
	stdout_base64?: string;
	stderr_base64?: string;
}
export function isProcessResult(value: unknown): value is ProcessResult {
	if (typeof value !== "object" || value === null) return false;
	return "status" in value && ["exited", "cancelled", "timeout", "spawn_error"].some(status => status === value.status)
		&& "exit_code" in value && (value.exit_code === null || Number.isInteger(value.exit_code))
		&& "stdout" in value && typeof value.stdout === "string" && "stderr" in value && typeof value.stderr === "string"
		&& "truncated" in value && typeof value.truncated === "boolean"
		&& "duration_ms" in value && typeof value.duration_ms === "number" && Number.isFinite(value.duration_ms) && value.duration_ms >= 0
		&& (!("decode_error" in value) || typeof value.decode_error === "string"
			&& "stdout_base64" in value && typeof value.stdout_base64 === "string"
			&& "stderr_base64" in value && typeof value.stderr_base64 === "string");
}

/** check 只控制非零退出；启动、超时、取消及解码失败不因 check=false 变成成功。 */
export function processFailure(value: unknown, check: boolean) {
	if (!isProcessResult(value)) return { error_code: "PROCESS_RESULT_INVALID", error: "Invalid process result; do not replay completed operations" };
	if (value.status !== "exited") return { error_code: `PROCESS_${value.status.toUpperCase()}`, error: `Process ${value.status}: ${value.stderr.slice(0, 600)}` };
	if (value.decode_error) return { error_code: "PROCESS_DECODE_ERROR", error: value.decode_error };
	if (check && value.exit_code !== 0) return { error_code: "PROCESS_EXIT", error: `Process exited ${value.exit_code}: ${value.stderr.slice(0, 600)}` };
	return undefined;
}
