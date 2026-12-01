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
				<Badge variant="subtle" className="rounded-md px-1.5 py-0 text-[9.5px]">
					{t("session.review")}
				</Badge>
			) : (
				<Badge variant="subtle" className="rounded-md px-1.5 py-0 text-[9.5px]">
					{t("session.subagent")}
				</Badge>
			)}
			{roleLabel ? (
				<Badge
					variant="secondary"
					className="max-w-32 truncate rounded-md px-1.5 py-0 font-mono text-[9.5px]"
					title={roleLabel}
				>
					{roleLabel}
				</Badge>
			) : null}
		</span>
	);
}
