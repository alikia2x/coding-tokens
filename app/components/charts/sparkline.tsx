import { useId } from "react";
import { useT } from "~/lib/i18n";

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
	const coords = values.map((value, index) => ({
		x: index * step,
		y: height - (value / max) * (height - 4) - 2,
	}));
	const points = coords.map((pt) => `${pt.x},${pt.y}`).join(" ");
	const last = coords.at(-1);
	const areaPoints =
		coords.length > 1 && last
			? `0,${height} ${points} ${last.x},${height}`
			: null;

	return (
		<svg
			viewBox={`0 0 ${width} ${height}`}
			className={className}
			role="img"
			aria-label={t("metric.costTrend")}
			preserveAspectRatio="none"
		>
			{areaPoints ? (
				<>
					<defs>
						<linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.2} />
							<stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
						</linearGradient>
					</defs>
					<polygon points={areaPoints} fill={`url(#${gradientId})`} />
				</>
			) : null}
			<polyline
				points={points}
				fill="none"
				stroke="var(--chart-1)"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
				vectorEffect="non-scaling-stroke"
			/>
		</svg>
	);
}
