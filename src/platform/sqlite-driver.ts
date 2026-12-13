import { DatabaseSync, type StatementSync } from "node:sqlite";

export type SqliteBindPrimitive = string | number | bigint | null | Uint8Array;

export type SqliteBindValue =
	| SqliteBindPrimitive
	| boolean
	| Record<string, SqliteBindPrimitive | boolean>;

export interface SqliteStatement<
	Row = Record<string, unknown>,
	Params extends SqliteBindValue[] = SqliteBindValue[],
> {
	all(...params: Params): Row[];
	get(...params: Params): Row | null;
	run(...params: Params): {
		changes: number;
		lastInsertRowid: number | bigint;
	};
}

export interface SqliteDatabase {
	exec(sql: string): void;
	run(
		sql: string,
		...params: SqliteBindValue[]
	): {
		changes: number;
		lastInsertRowid: number | bigint;
	};
	prepare<
		Row = Record<string, unknown>,
		Params extends SqliteBindValue[] = SqliteBindValue[],
	>(sql: string): SqliteStatement<Row, Params>;
	query<
		Row = Record<string, unknown>,
		Params extends SqliteBindValue[] = SqliteBindValue[],
	>(sql: string): SqliteStatement<Row, Params>;
	transaction<Result>(fn: () => Result): () => Result;
	close(): void;
}

function normalizeBindScalar(param: unknown): SqliteBindPrimitive {
	if (param === undefined || param === null) {
		return null;
	}
	if (typeof param === "boolean") {
		return param ? 1 : 0;
	}
	if (
		typeof param === "string" ||
		typeof param === "number" ||
		typeof param === "bigint" ||
		param instanceof Uint8Array
	) {
		return param;
	}
	return String(param);
}

function normalizeBindParam(
	param: unknown,
): SqliteBindPrimitive | Record<string, SqliteBindPrimitive> {
	if (
		param === undefined ||
		param === null ||
		typeof param === "boolean" ||
		typeof param === "string" ||
		typeof param === "number" ||
		typeof param === "bigint" ||
		param instanceof Uint8Array
	) {
		return normalizeBindScalar(param);
	}
	if (typeof param === "object") {
		const out: Record<string, SqliteBindPrimitive> = {};
		for (const [key, value] of Object.entries(
			param as Record<string, unknown>,
		)) {
			out[key] = normalizeBindScalar(value);
		}
		return out;
	}
	return String(param);
}

function normalizeBindParams(
	params: readonly unknown[],
): Array<SqliteBindPrimitive | Record<string, SqliteBindPrimitive>> {
	return params.map(normalizeBindParam);
}

function wrapStatement<
	Row = Record<string, unknown>,
	Params extends SqliteBindValue[] = SqliteBindValue[],
>(stmt: StatementSync): SqliteStatement<Row, Params> {
	return {
		all(...params: Params): Row[] {
			const bound = normalizeBindParams(params);
			return stmt.all(...(bound as never[])) as unknown as Row[];
		},
		get(...params: Params): Row | null {
			const bound = normalizeBindParams(params);
			const row = stmt.get(...(bound as never[]));
			return row === undefined ? null : (row as unknown as Row);
		},
		run(...params: Params): {
			changes: number;
			lastInsertRowid: number | bigint;
		} {
			const bound = normalizeBindParams(params);
			const result = stmt.run(...(bound as never[]));
			return {
				changes: Number(result.changes),
				lastInsertRowid: result.lastInsertRowid,
			};
		},
	};
}

export interface OpenSqliteOptions {
	readonly?: boolean;
}

export function openSqliteDatabase(
	location: string,
	options: OpenSqliteOptions = {},
): SqliteDatabase {
	const rawDb = options.readonly
		? new DatabaseSync(location, { readOnly: true })
		: new DatabaseSync(location);
	let txDepth = 0;

	return {
		exec(sql: string): void {
			rawDb.exec(sql);
		},
		run(
			sql: string,
			...params: SqliteBindValue[]
		): {
			changes: number;
			lastInsertRowid: number | bigint;
		} {
			if (params.length === 0) {
				rawDb.exec(sql);
				return { changes: 0, lastInsertRowid: 0 };
			}
			const bound = normalizeBindParams(params);
			const result = rawDb.prepare(sql).run(...(bound as never[]));
			return {
				changes: Number(result.changes),
				lastInsertRowid: result.lastInsertRowid,
			};
		},
		prepare<
			Row = Record<string, unknown>,
			Params extends SqliteBindValue[] = SqliteBindValue[],
		>(sql: string): SqliteStatement<Row, Params> {
			return wrapStatement<Row, Params>(rawDb.prepare(sql));
		},
		query<
			Row = Record<string, unknown>,
			Params extends SqliteBindValue[] = SqliteBindValue[],
		>(sql: string): SqliteStatement<Row, Params> {
			return wrapStatement<Row, Params>(rawDb.prepare(sql));
		},
		transaction<Result>(fn: () => Result): () => Result {
			return (): Result => {
				const savepointName = `sp_${txDepth}`;
				const isNested = txDepth > 0;
				rawDb.exec(isNested ? `SAVEPOINT ${savepointName}` : "BEGIN");
				txDepth += 1;
				try {
					const result = fn();
					rawDb.exec(
						isNested ? `RELEASE SAVEPOINT ${savepointName}` : "COMMIT",
					);
					return result;
				} catch (error) {
					try {
						rawDb.exec(
							isNested
								? `ROLLBACK TO SAVEPOINT ${savepointName}; RELEASE SAVEPOINT ${savepointName}`
								: "ROLLBACK",
						);
					} catch {
						// Ignore rollback failure if connection is already aborted or closed.
					}
					throw error;
				} finally {
					txDepth -= 1;
				}
			};
		},
		close(): void {
			rawDb.close();
		},
	};
}
