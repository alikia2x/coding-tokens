import { useId } from "react";
import { useT } from "~/lib/i18n";

interface Point {
	x: number;
	y: number;
}

function buildSmoothLinePath(coords: Point[], width: number): string {
	const first = coords[0];
	if (!first) return "";
	if (coords.length === 1) {
		return `M 0,${first.y} L ${width},${first.y}`;
	}
	let d = `M ${first.x},${first.y}`;
	for (let i = 1; i < coords.length; i += 1) {
		const prev = coords[i - 1] as Point;
		const curr = coords[i] as Point;
		const midX = (prev.x + curr.x) / 2;
		d += ` C ${midX},${prev.y} ${midX},${curr.y} ${curr.x},${curr.y}`;
	}
	return d;
}

export function Sparkline({
	values,
	className,
}: {
	values: number[];
	className?: string;
}) {
	const t = useT();
	const gradientId = useId().replace(/:/g, "");
	if (values.length === 0) return null;
	const width = 96;
	const height = 24;
	const rawMax = Math.max(0, ...values);
	const max = rawMax > 0 ? rawMax : 1;
	const step = values.length > 1 ? width / (values.length - 1) : width;
	const coords: Point[] = values.map((value, index) => ({
		x: index * step,
		y: height - (value / max) * (height - 4) - 2,
	}));
	const linePath = buildSmoothLinePath(coords, width);
	const first = coords[0];
	const last = coords.at(-1);
	const areaPath =
		coords.length > 1 && first && last
			? `${linePath} L ${last.x},${height} L ${first.x},${height} Z`
			: null;

	return (
		<svg
			viewBox={`0 0 ${width} ${height}`}
			className={className}
			role="img"
			aria-label={t("metric.costTrend")}
			preserveAspectRatio="none"
		>
			{areaPath ? (
				<>
					<defs>
						<linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.14} />
							<stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
						</linearGradient>
					</defs>
					<path d={areaPath} fill={`url(#${gradientId})`} />
				</>
			) : null}
			<path
				d={linePath}
				fill="none"
				stroke="var(--chart-1)"
				strokeWidth="1.4"
				strokeLinecap="round"
				strokeLinejoin="round"
				vectorEffect="non-scaling-stroke"
			/>
		</svg>
	);
}
