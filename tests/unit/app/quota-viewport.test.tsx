import { expect, test } from "bun:test";
import {
	moveQuotaWindow,
	resolveQuotaWindow,
	savedQuotaWindow,
} from "../../../app/components/quota-viewport";
import { useAppStore } from "../../../app/lib/store";

test("quota viewport follows the right edge, preserves historical dates across providers and resets explicitly", () => {
	const before = useAppStore.getState();
	const limits = { start: 0, end: 900000 };
	const initial = { start: 300000, end: 1000000 };
	const newer = { start: 200000, end: 1000000 };
	const pinned = savedQuotaWindow({ start: 600000, end: 900000 }, limits);
	expect(resolveQuotaWindow(pinned, initial, newer)).toEqual({
		start: 700000,
		end: 1000000,
	});
	const historical = { start: 100000, end: 400000 };
	try {
		before.setQuotaViewport(savedQuotaWindow(historical, limits));
		before.setQuotasHistoryProvider("codex");
		const saved = useAppStore.getState().quotasPage.quotaViewport;
		expect(resolveQuotaWindow(saved, initial, newer)).toEqual(historical);
		before.setQuotaViewport(null);
		expect(
			resolveQuotaWindow(
				useAppStore.getState().quotasPage.quotaViewport,
				initial,
				newer,
			),
		).toEqual(initial);
	} finally {
		useAppStore.setState({ quotasPage: before.quotasPage });
	}
});
test("zoom anchors the pointer and panning preserves width at both edges", () => {
	const bounds = { start: 0, end: 1000000 };
	const zoom = moveQuotaWindow(bounds, bounds, 0, 0.5, 0.25);
	expect(zoom).toEqual({ start: 125000, end: 625000 });
	expect(moveQuotaWindow(zoom, bounds, -2, 1, 0)).toEqual({
		start: 0,
		end: 500000,
	});
	expect(moveQuotaWindow(zoom, bounds, 1, 1, 0)).toEqual({
		start: 500000,
		end: 1000000,
	});
	expect(moveQuotaWindow(zoom, bounds, 0, 5, 0.8)).toEqual(bounds);
	const small = moveQuotaWindow(zoom, bounds, 0, 0.001, 0.5);
	expect(small.end - small.start).toBe(60000);
});
