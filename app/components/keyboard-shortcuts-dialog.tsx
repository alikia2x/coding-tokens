import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useT } from "~/lib/i18n";
import { modKeyLabel, SHORTCUT_GROUPS } from "~/lib/use-app-shortcuts";

export function KeyboardShortcutsDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const t = useT();
	const mod = modKeyLabel();

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-lg">
				<DialogHeader className="border-b border-border-subtle px-5 py-4 select-none">
					<DialogTitle>{t("shortcuts.title")}</DialogTitle>
					<DialogDescription>
						{t("shortcuts.editingDescription")}
					</DialogDescription>
				</DialogHeader>
				<ScrollArea className="max-h-[68vh]" overflow="y">
					<div className="space-y-5 px-5 py-4 select-none">
						{SHORTCUT_GROUPS.map((group) => (
							<section key={group.id} className="space-y-1.5">
								<h3 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
									{t(group.label)}
								</h3>
								<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/50 px-3">
									{group.items.map((item) => (
										<div
											key={item.id}
											className="flex items-center justify-between gap-4 py-2 text-[12.5px]"
										>
											<span className="text-foreground/90">
												{t(item.label)}
											</span>
											<div className="flex shrink-0 items-center gap-1 select-none">
												{item.keys.map((token) => (
													<kbd
														key={token}
														className="inline-flex min-w-5 items-center justify-center rounded-md border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-muted-foreground shadow-2xs"
													>
														{token}
													</kbd>
												))}
											</div>
										</div>
									))}
								</div>
							</section>
						))}
						<div className="flex items-center justify-between gap-4 rounded-xl border border-border-subtle/80 bg-surface/45 px-3 py-2 text-[12px]">
							<span className="text-muted-foreground">
								{t("shortcuts.editing")}
							</span>
							<div className="flex shrink-0 items-center gap-1 select-none">
								{[mod, "C", "V", "X", "A"].map((token) => (
									<kbd
										key={token}
										className="inline-flex min-w-5 items-center justify-center rounded-md border border-border-subtle bg-card px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-muted-foreground shadow-2xs"
									>
										{token}
									</kbd>
								))}
							</div>
						</div>
					</div>
				</ScrollArea>
			</DialogContent>
		</Dialog>
	);
}
