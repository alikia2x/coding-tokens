import { Badge } from "~/components/ui/badge";
import { useT } from "~/lib/i18n";

export function SessionRoleBadge({
	isReview,
	isSubagent,
	subagentRole,
	subagentType,
}: {
	isReview: boolean;
	isSubagent: boolean;
	subagentRole?: string | null;
	subagentType?: string | null;
}) {
	const t = useT();
	const roleLabel = subagentRole || subagentType || null;
	if (!isReview && !isSubagent) return null;
	return (
		<span className="inline-flex items-center gap-1">
			{isReview ? (
				<Badge variant="outline" className="rounded text-[9px]">
					{t("session.review")}
				</Badge>
			) : (
				<Badge variant="outline" className="rounded text-[9px]">
					{t("session.subagent")}
				</Badge>
			)}
			{roleLabel ? (
				<Badge
					variant="secondary"
					className="max-w-32 truncate rounded font-mono text-[9px]"
					title={roleLabel}
				>
					{roleLabel}
				</Badge>
			) : null}
		</span>
	);
}
