import { cn } from "cn";
import {
	type ComponentPropsWithoutRef,
	forwardRef,
	useImperativeHandle,
	useRef,
} from "react";

type ScrollAxisMode = "x" | "y" | "both";

type ScrollOverflowConfig =
	| ScrollAxisMode
	| {
			x?: "hidden" | "scroll" | "visible" | "visible-hidden";
			y?: "hidden" | "scroll" | "visible" | "visible-hidden";
	  };

export interface ScrollAreaHandle {
	getViewport: () => HTMLElement | null;
	getElement: () => HTMLElement | null;
	osInstance: () => null;
}

export interface ScrollAreaProps
	extends Omit<ComponentPropsWithoutRef<"div">, "children"> {
	children?: React.ReactNode;
	contentClassName?: string;
	overflow?: ScrollOverflowConfig;
	options?: unknown;
	events?: unknown;
	defer?: boolean | IdleRequestOptions;
}

function overflowClass(overflow: ScrollAreaProps["overflow"]): string {
	if (!overflow || overflow === "both") return "overflow-auto";
	if (overflow === "y") return "overflow-x-hidden overflow-y-auto";
	if (overflow === "x") return "overflow-x-auto overflow-y-hidden";
	const xClass =
		overflow.x === "hidden"
			? "overflow-x-hidden"
			: overflow.x === "visible"
				? "overflow-x-visible"
				: "overflow-x-auto";
	const yClass =
		overflow.y === "hidden"
			? "overflow-y-hidden"
			: overflow.y === "visible"
				? "overflow-y-visible"
				: "overflow-y-auto";
	return `${xClass} ${yClass}`;
}

export const ScrollArea = forwardRef<ScrollAreaHandle, ScrollAreaProps>(
	function ScrollArea(
		{
			className,
			contentClassName,
			children,
			overflow = "both",
			options: _options,
			events: _events,
			defer: _defer,
			...props
		},
		ref,
	) {
		const viewportRef = useRef<HTMLDivElement>(null);

		useImperativeHandle(
			ref,
			() => ({
				getViewport: () => viewportRef.current,
				getElement: () => viewportRef.current,
				osInstance: () => null,
			}),
			[],
		);

		return (
			<div
				ref={viewportRef}
				data-slot="scroll-area"
				className={cn(overflowClass(overflow), className)}
				{...props}
			>
				{contentClassName ? (
					<div className={contentClassName}>{children}</div>
				) : (
					children
				)}
			</div>
		);
	},
);
