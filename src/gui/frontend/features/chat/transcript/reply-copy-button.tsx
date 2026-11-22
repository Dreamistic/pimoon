import { useState } from "react";
import { Check, CircleAlert, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import { IconButton } from "@/ui/icon-button.tsx";
import type { TranscriptReply } from "./transcript-replies.ts";

export function ReplyCopyButton({ answer }: { answer: TranscriptReply["answer"] }) {
	const [feedback, setFeedback] = useState<{ answer: typeof answer; success: boolean }>();
	const state = feedback?.answer === answer ? feedback.success ? "已复制" : "复制失败" : "";
	return <>
		<IconButton label="复制回复全文" tooltip={state || "复制回复全文"} size="icon-sm" onClick={async () => {
			try {
				await navigator.clipboard.writeText(answer.map(({ text }) => text).join("\n\n"));
				setFeedback({ answer, success: true });
			} catch {
				setFeedback({ answer, success: false });
			}
		}}>
			<MorphIcon aria-hidden="true" icon={state === "已复制" ? Check : state ? CircleAlert : Copy} spring="smooth" size="1em" />
		</IconButton>
		<span className="sr-only" role="status">{state}</span>
	</>;
}
