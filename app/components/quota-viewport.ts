import { useLayoutEffect, useRef, useState } from "react";
import { type QuotaViewport, useAppStore } from "../lib/store";

export type TimeWindow = { start: number; end: number };

export function moveQuotaWindow(
	view: TimeWindow,
	limits: TimeWindow,
	shift: number,
	factor: number,
	anchor: number,
) {
	const span = view.end - view.start;
	const width = Math.min(
		limits.end - limits.start,
		Math.max(Math.min(span, 60000), span * factor),
	);
	const start = Math.max(
		limits.start,
		Math.min(
			limits.end - width,
			view.start + shift * span + (span - width) * anchor,
		),
	);
	return { start, end: start + width };
}

export function savedQuotaWindow(
	view: TimeWindow,
	limits: TimeWindow,
): QuotaViewport {
	return {
		span: view.end - view.start,
		end: limits.end - view.end < 1 ? null : view.end,
		earliest: limits.start,
	};
}
export function resolveQuotaWindow(
	saved: QuotaViewport | null,
	initial: TimeWindow,
	limits: TimeWindow,
) {
	if (
		!saved ||
		!Number.isFinite(saved.span) ||
		saved.span <= 0 ||
		(saved.end !== null && !Number.isFinite(saved.end))
	) {
		return initial;
	}
	const end = saved.end ?? limits.end;
	if (!Number.isFinite(end)) return initial;
	return { start: end - saved.span, end };
}
export function useQuotaViewport(initial: TimeWindow, available: TimeWindow) {
	const plot = useRef<HTMLDivElement>(null);
	const custom = useAppStore((state) => state.quotasPage.quotaViewport);
	const setCustom = useAppStore((state) => state.setQuotaViewport);
	const limits = {
		start: Math.min(available.start, custom?.earliest ?? available.start),
		end: available.end,
	};
	const [cursor, setCursor] = useState<number | null>(null);
	const [width, setWidth] = useState(800);
	const view = resolveQuotaWindow(custom, initial, limits);
	const current = useRef(view);
	const bounds = useRef(limits);
	useLayoutEffect(() => {
		bounds.current = limits;
		current.current = view;
	});
	const reset = () => {
		current.current = initial;
		setCustom(null);
		setCursor(null);
	};
	const zoom = (factor: number) =>
		setCustom(
			savedQuotaWindow(moveQuotaWindow(view, limits, 0, factor, 0.5), limits),
		);
	useLayoutEffect(() => {
		if (!plot.current) return;
		const node = plot.current;
		const observer = new ResizeObserver(([entry]) => {
			if (entry && entry.contentRect.width > 0) {
				setWidth(entry.contentRect.width);
			}
		});
		observer.observe(node);
		const pointers = new Map<number, number>();
		let frame = 0;
		let nextCursor: number | null = null;
		let changed = false;
		function schedule(cursor: number | null, move = false) {
			nextCursor = cursor;
			changed ||= move;
			if (!frame)
				frame = requestAnimationFrame(() => {
					frame = 0;
					if (changed)
						setCustom(savedQuotaWindow(current.current, bounds.current));
					setCursor(nextCursor);
					changed = false;
				});
		}
		function move(shift: number, scale: number, anchor: number) {
			current.current = moveQuotaWindow(
				current.current,
				bounds.current,
				shift,
				scale,
				anchor,
			);
			schedule(null, true);
		}
		function fraction(x: number) {
			const rect = node.getBoundingClientRect();
			if (rect.width <= 0) return 0.5;
			return Math.max(0, Math.min(1, (x - rect.left) / rect.width));
		}
		function wheel(e: WheelEvent) {
			if (e.deltaX === 0 && e.deltaY === 0) return;
			if (node.clientWidth <= 0) return;
			const pinch = e.ctrlKey || e.metaKey;
			if (!pinch && !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX))
				return;
			e.preventDefault();
			const unit =
				e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? node.clientWidth : 1;
			if (pinch)
				move(
					0,
					Math.exp(Math.max(-1, Math.min(1, e.deltaY * unit * 0.008))),
					fraction(e.clientX),
				);
			else move(((e.deltaX || e.deltaY) * unit) / node.clientWidth, 1, 0);
		}
		function down(e: PointerEvent) {
			if (e.button !== 0) return;
			node.setPointerCapture(e.pointerId);
			pointers.set(e.pointerId, fraction(e.clientX));
			schedule(null);
		}
		function motion(e: PointerEvent) {
			const x = fraction(e.clientX);
			const prev = pointers.get(e.pointerId);
			if (prev === undefined) {
				if (!pointers.size) schedule(x);
				return;
			}
			pointers.set(e.pointerId, x);
			const other = Array.from(pointers).find(
				([id]) => id !== e.pointerId,
			)?.[1];
			if (other === undefined) move(prev - x, 1, 0);
			else if (Math.abs(x - other) > 0.005)
				move(0, Math.abs(prev - other) / Math.abs(x - other), other);
		}
		function up(e: PointerEvent) {
			pointers.delete(e.pointerId);
		}
		function leave() {
			schedule(null);
		}
		// macOS WebKit delivers trackpad pinch as GestureEvent instead of wheel.
		let scale = 1;
		function gesture(e: Event) {
			e.preventDefault();
			const event = e as Event & { scale: number; clientX: number };
			if (e.type === "gesturestart") scale = 1;
			else if (event.scale > 0 && pointers.size < 2) {
				move(
					0,
					scale / event.scale,
					Number.isFinite(event.clientX) ? fraction(event.clientX) : 0.5,
				);
				scale = event.scale;
			}
		}
		const controller = new AbortController();
		const options = { signal: controller.signal, passive: false };
		node.addEventListener(
			"dblclick",
			() => {
				changed = false;
				nextCursor = null;
				current.current = bounds.current;
				setCustom(null);
				setCursor(null);
			},
			options,
		);
		node.addEventListener("wheel", wheel, options);
		node.addEventListener("gesturestart", gesture, options);
		node.addEventListener("gesturechange", gesture, options);
		node.addEventListener("pointerdown", down, options);
		node.addEventListener("pointermove", motion, options);
		node.addEventListener("pointerup", up, options);
		node.addEventListener("pointercancel", up, options);
		node.addEventListener("lostpointercapture", up, options);
		node.addEventListener("pointerleave", leave, options);
		return () => {
			controller.abort();
			observer.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [setCustom]);
	return { plot, view, width, cursor, reset, zoom, custom, limits };
}
