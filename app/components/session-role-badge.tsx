import { Badge } from "~/components/ui/badge";
import { useT } from "~/lib/i18n";

export function SessionRoleBadge({
	isReview,
	isSubagent,
	subagentRole,
	subagentType,
	title,
}: {
	isReview: boolean;
	isSubagent: boolean;
	subagentRole?: string | null;
	subagentType?: string | null;
	title?: string | null;
}) {
	const t = useT();
	if (!isReview && !isSubagent) return null;

	const roleLabel = subagentRole?.trim() || subagentType?.trim() || null;
	if (roleLabel && title) {
		const normalizedTitle = title
			.replace(/^(?:Subagent|Review)\s*:\s*/iu, "")
			.trim()
			.toLowerCase();
		if (normalizedTitle === roleLabel.toLowerCase()) {
			return null;
		}
	}

	const label =
		roleLabel || (isReview ? t("session.review") : t("session.subagent"));

	return (
		<Badge
			variant="subtle"
			className="max-w-36 shrink-0 rounded-md px-1.5 py-0 text-[10px] font-medium"
			title={label}
		>
			<span className="min-w-0 truncate">{label}</span>
		</Badge>
	);
}
