import { describe, expect, test } from "bun:test";
import type { QuotaProviderConfig, QuotaProviderSnapshot } from "@shared/types";
import {
	insertQuotaSnapshots,
	pruneQuotaSnapshots,
} from "../../../server/data/quota-db";
import { computeQuotaValuePayload } from "../../../server/data/quota-value";
import {
	openSqliteDatabase,
	type SqliteDatabase,
} from "../../../src/platform/sqlite-driver";

const HOUR_MS = 3_600_000;

function createTestDb(): SqliteDatabase {
	const db = openSqliteDatabase(":memory:");
	db.exec(`
		CREATE TABLE usage_records (
			harness TEXT NOT NULL,
			session_id TEXT NOT NULL,
			message_id TEXT NOT NULL,
			model TEXT NOT NULL,
			timestamp INTEGER,
			input_tokens INTEGER NOT NULL DEFAULT 0,
			output_tokens INTEGER NOT NULL DEFAULT 0,
			cache_read_tokens INTEGER NOT NULL DEFAULT 0,
			cache_write_tokens INTEGER NOT NULL DEFAULT 0,
			cost_usd REAL,
			PRIMARY KEY (harness, session_id, message_id)
		);
		CREATE TABLE quota_snapshots (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			provider_id TEXT NOT NULL,
			account_key TEXT NOT NULL,
			credential_status TEXT NOT NULL,
			fetch_status TEXT NOT NULL,
			auth_source TEXT NOT NULL,
			plan_name TEXT,
			account_label TEXT,
			primary_used_percent REAL,
			secondary_used_percent REAL,
			primary_resets_at INTEGER,
			secondary_resets_at INTEGER,
			windows_json TEXT NOT NULL,
			extra_usage_json TEXT,
			reset_credits_count INTEGER,
			reset_credits_json TEXT,
			error_code TEXT,
			error_message TEXT,
			fetched_at INTEGER NOT NULL
		);
	`);
	return db;
}

describe("computeQuotaValuePayload persistence and pricing", () => {
	test("persists cycle observations so history survives snapshot pruning and honors price overrides", () => {
		const db = createTestDb();
		const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
		const cycleStart = nowMs - 6 * HOUR_MS;
		const resetsAt = cycleStart + 5 * HOUR_MS;

		db.query(
			`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			"codex",
			"sess-1",
			"msg-1",
			"gpt-5",
			cycleStart + HOUR_MS,
			500_000,
			100_000,
			10,
		);

		const snap1: QuotaProviderSnapshot = {
			providerId: "codex",
			accountKey: "acct-1",
			displayName: "Codex",
			harnessId: "codex",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "plus",
			accountLabel: "user@example.com",
			windows: [
				{
					id: "secondary",
					label: "Weekly",
					usedPercent: 0,
					remainingPercent: 100,
					windowMinutes: 10_080,
					resetsAt,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: false,
					paceExpectedPercent: null,
				},
			],
			extraUsage: null,
			resetCreditsCount: null,
			errorCode: null,
			errorMessage: null,
			fetchedAt: cycleStart + 5 * 60_000,
			lastValidAt: cycleStart + 5 * 60_000,
			stale: false,
		};
		const baseWindow = snap1.windows[0];
		if (!baseWindow) {
			throw new Error("Expected initial window");
		}
		const snap2: QuotaProviderSnapshot = {
			...snap1,
			windows: [
				{
					...baseWindow,
					usedPercent: 20,
					remainingPercent: 80,
				},
			],
			fetchedAt: cycleStart + 2 * HOUR_MS,
			lastValidAt: cycleStart + 2 * HOUR_MS,
		};

		insertQuotaSnapshots(db, [snap1, snap2]);

		const defaultConfigs: QuotaProviderConfig[] = [
			{
				providerId: "codex",
				enabled: true,
				hasManualKey: false,
				monthlyPriceUsd: null,
			},
		];

		const first = computeQuotaValuePayload(db, [snap2], defaultConfigs, {
			nowMs,
		});
		expect(first.providers).toHaveLength(1);
		const codex = first.providers[0];
		if (!codex) throw new Error("Expected codex report");
		// $10 for 20% weekly => $50/wk => $50 * (30/7) ≈ $214.29/mo => / $20 ≈ 10.71x
		expect(codex.monthlyPriceUsd).toBe(20);
		expect(codex.windows[0]?.estimatedCapacityUsd).toBeCloseTo(50, 3);
		expect(codex.planMultiplier).toBeCloseTo((50 * (30 / 7)) / 20, 2);
		expect(codex.realizedMultiplier).toBeCloseTo(0.5, 3);

		// Prune all raw quota snapshots; persisted observation should still survive!
		pruneQuotaSnapshots(db, nowMs + HOUR_MS);

		const overrideConfigs: QuotaProviderConfig[] = [
			{
				providerId: "codex",
				enabled: true,
				hasManualKey: false,
				monthlyPriceUsd: 10,
			},
		];
		const afterPrune = computeQuotaValuePayload(db, [snap2], overrideConfigs, {
			nowMs,
		});
		const codexAfter = afterPrune.providers[0];
		if (!codexAfter) throw new Error("Expected codex report after prune");
		expect(codexAfter.totalObservations).toBe(1);
		expect(codexAfter.monthlyPriceUsd).toBe(10);
		expect(codexAfter.priceSource).toBe("user");
		expect(codexAfter.planMultiplier).toBeCloseTo((50 * (30 / 7)) / 10, 2);
		expect(codexAfter.realizedMultiplier).toBeCloseTo(1, 3);
	});
});
