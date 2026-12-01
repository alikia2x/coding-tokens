import type { CustomModelPriceRule, HarnessName } from "@shared/types";
import type { Catalog } from "../../src/pricing/modelsdev";
import type { StoreDatabase } from "./database";
import { runBounded, runStreamingSync, yieldTick } from "./sync-coordinator";

export interface IndexProgressEvent {
	phase: string;
	completed: number;
	total: number;
}

export interface IndexSyncResult {
	fingerprints: Record<string, string>;
	updatedHarnesses: HarnessName[];
	catalogRebuiltHarnesses: HarnessName[];
	warnings: string[];
}

export { runBounded, yieldTick };

export async function syncHarnessesToDatabase(options: {
	db: StoreDatabase;
	catalog: Catalog | null;
	rules: Record<string, CustomModelPriceRule>;
	yieldBetweenSteps?: boolean;
	useWorkers?: boolean;
	concurrency?: number | "auto";
	onProgress?: (event: IndexProgressEvent) => void;
}): Promise<IndexSyncResult> {
	const result = await runStreamingSync({
		db: options.db,
		catalog: options.catalog,
		rules: options.rules,
		useWorkers: options.useWorkers ?? false,
		concurrency: options.concurrency ?? "auto",
		yieldBetweenSteps: options.yieldBetweenSteps ?? true,
		onProgress: (event) => {
			options.onProgress?.({
				phase: event.phase,
				completed: event.completed,
				total: event.total,
			});
		},
	});
	return {
		fingerprints: result.fingerprints,
		updatedHarnesses: result.updatedHarnesses,
		catalogRebuiltHarnesses: result.catalogRebuiltHarnesses,
		warnings: result.warnings,
	};
}
