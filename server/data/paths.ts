import { defaultPlatformPathService } from "../../src/platform/paths";
import { defaultHarnessRegistry } from "../../src/providers/registry";

export function harnessPaths(): Record<string, string[]> {
	const paths: Record<string, string[]> = {};
	for (const provider of defaultHarnessRegistry.getAll()) {
		const id = provider.metadata.id;
		const watchPaths = provider.getWatchPaths(defaultPlatformPathService);
		paths[id] = watchPaths.length
			? watchPaths
			: defaultPlatformPathService.resolveHarnessPaths(id);
	}
	return paths;
}
