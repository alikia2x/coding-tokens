import { dlopen, FFIType, type Pointer, ptr } from "bun:ffi";

export interface WindowSize {
	width: number;
	height: number;
}

export interface MinSizeGuardWindow {
	ptr?: Pointer | number | bigint | null;
	on: (name: string, handler: (event: unknown) => void) => void;
	setSize: (width: number, height: number) => unknown;
	getSize?: () => WindowSize;
}

export const DEFAULT_MIN_WINDOW_SIZE: WindowSize = {
	width: 920,
	height: 620,
};

type FFIPointer = Pointer | bigint;

interface MacOSObjCBridge {
	objcGetClass: (name: Buffer) => FFIPointer | null;
	selRegisterName: (name: Buffer) => FFIPointer | null;
	objectGetClass: (obj: FFIPointer) => FFIPointer | null;
	classGetInstanceMethod: (
		cls: FFIPointer,
		sel: FFIPointer,
	) => FFIPointer | null;
	classGetClassMethod: (cls: FFIPointer, sel: FFIPointer) => FFIPointer | null;
	msgSendPtr0: (self: FFIPointer, cmd: FFIPointer) => FFIPointer | null;
	msgSendPtr1: (
		self: FFIPointer,
		cmd: FFIPointer,
		arg1: FFIPointer,
	) => FFIPointer | null;
	msgSendBool1: (
		self: FFIPointer,
		cmd: FFIPointer,
		arg1: FFIPointer,
	) => boolean;
	msgSendVoid0: (self: FFIPointer, cmd: FFIPointer) => void;
	msgSendVoid1: (self: FFIPointer, cmd: FFIPointer, arg1: FFIPointer) => void;
	msgSendSetArg: (
		self: FFIPointer,
		cmd: FFIPointer,
		argLocation: FFIPointer,
		index: number,
	) => void;
	msgSendPerformOnMain: (
		self: FFIPointer,
		cmd: FFIPointer,
		selector: FFIPointer,
		arg: FFIPointer | null,
		waitUntilDone: boolean,
	) => void;
}

let cachedObjCBridge: MacOSObjCBridge | null = null;

function toFFIPointer(value: number | bigint): FFIPointer {
	return typeof value === "bigint" ? value : (value as Pointer);
}

function toCString(value: string): Buffer {
	return Buffer.from(`${value}\0`, "utf8");
}

function getMacOSObjCBridge(): MacOSObjCBridge | null {
	if (cachedObjCBridge) return cachedObjCBridge;
	try {
		const appkit = dlopen(
			"/System/Library/Frameworks/AppKit.framework/AppKit",
			{
				NSApplicationLoad: {
					args: [],
					returns: FFIType.bool,
				},
			},
		);
		appkit.symbols.NSApplicationLoad();

		const objcRuntime = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_getClass: { args: [FFIType.cstring], returns: FFIType.ptr },
			sel_registerName: { args: [FFIType.cstring], returns: FFIType.ptr },
			object_getClass: { args: [FFIType.ptr], returns: FFIType.ptr },
			class_getInstanceMethod: {
				args: [FFIType.ptr, FFIType.ptr],
				returns: FFIType.ptr,
			},
			class_getClassMethod: {
				args: [FFIType.ptr, FFIType.ptr],
				returns: FFIType.ptr,
			},
		});
		const msgSendPtr0Lib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [FFIType.ptr, FFIType.ptr],
				returns: FFIType.ptr,
			},
		});
		const msgSendPtr1Lib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
				returns: FFIType.ptr,
			},
		});
		const msgSendBool1Lib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
				returns: FFIType.bool,
			},
		});
		const msgSendVoid0Lib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [FFIType.ptr, FFIType.ptr],
				returns: FFIType.void,
			},
		});
		const msgSendVoid1Lib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
				returns: FFIType.void,
			},
		});
		const msgSendSetArgLib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i64],
				returns: FFIType.void,
			},
		});
		const msgSendPerformOnMainLib = dlopen("/usr/lib/libobjc.A.dylib", {
			objc_msgSend: {
				args: [
					FFIType.ptr,
					FFIType.ptr,
					FFIType.ptr,
					FFIType.ptr,
					FFIType.bool,
				],
				returns: FFIType.void,
			},
		});

		cachedObjCBridge = {
			objcGetClass: objcRuntime.symbols.objc_getClass,
			selRegisterName: objcRuntime.symbols.sel_registerName,
			objectGetClass: objcRuntime.symbols.object_getClass,
			classGetInstanceMethod: objcRuntime.symbols.class_getInstanceMethod,
			classGetClassMethod: objcRuntime.symbols.class_getClassMethod,
			msgSendPtr0: msgSendPtr0Lib.symbols.objc_msgSend,
			msgSendPtr1: msgSendPtr1Lib.symbols.objc_msgSend,
			msgSendBool1: msgSendBool1Lib.symbols.objc_msgSend,
			msgSendVoid0: msgSendVoid0Lib.symbols.objc_msgSend,
			msgSendVoid1: msgSendVoid1Lib.symbols.objc_msgSend,
			msgSendSetArg: msgSendSetArgLib.symbols.objc_msgSend,
			msgSendPerformOnMain: msgSendPerformOnMainLib.symbols.objc_msgSend,
		};
		return cachedObjCBridge;
	} catch {
		return null;
	}
}

export function computeClampedWindowSize(
	width: number,
	height: number,
	minSize: WindowSize = DEFAULT_MIN_WINDOW_SIZE,
): WindowSize | null {
	if (!Number.isFinite(width) || !Number.isFinite(height)) {
		return null;
	}
	if (width >= minSize.width && height >= minSize.height) {
		return null;
	}
	return {
		width: Math.max(minSize.width, width),
		height: Math.max(minSize.height, height),
	};
}

export function applyMacOSWindowMinSize(
	windowPtr: number | bigint,
	minSize: WindowSize = DEFAULT_MIN_WINDOW_SIZE,
): boolean {
	if (process.platform !== "darwin") return false;
	if (!windowPtr) return false;
	if (typeof windowPtr === "number" && !Number.isFinite(windowPtr)) {
		return false;
	}
	if (
		!Number.isFinite(minSize.width) ||
		!Number.isFinite(minSize.height) ||
		minSize.width < 0 ||
		minSize.height < 0
	) {
		return false;
	}

	const bridge = getMacOSObjCBridge();
	if (!bridge) return false;

	try {
		const poolClass = bridge.objcGetClass(toCString("NSAutoreleasePool"));
		const nsWindowClass = bridge.objcGetClass(toCString("NSWindow"));
		const nsInvocationClass = bridge.objcGetClass(toCString("NSInvocation"));
		if (!poolClass || !nsWindowClass || !nsInvocationClass) return false;

		const selAlloc = bridge.selRegisterName(toCString("alloc"));
		const selInit = bridge.selRegisterName(toCString("init"));
		const selDrain = bridge.selRegisterName(toCString("drain"));
		const selIsKindOfClass = bridge.selRegisterName(
			toCString("isKindOfClass:"),
		);
		const selMethodSignature = bridge.selRegisterName(
			toCString("methodSignatureForSelector:"),
		);
		const selInvocationWithSig = bridge.selRegisterName(
			toCString("invocationWithMethodSignature:"),
		);
		const selSetTarget = bridge.selRegisterName(toCString("setTarget:"));
		const selSetSelector = bridge.selRegisterName(toCString("setSelector:"));
		const selSetArgumentAtIndex = bridge.selRegisterName(
			toCString("setArgument:atIndex:"),
		);
		const selRetainArguments = bridge.selRegisterName(
			toCString("retainArguments"),
		);
		const selPerformOnMain = bridge.selRegisterName(
			toCString("performSelectorOnMainThread:withObject:waitUntilDone:"),
		);
		const selInvoke = bridge.selRegisterName(toCString("invoke"));
		const selSetMinSize = bridge.selRegisterName(toCString("setMinSize:"));
		const selSetContentMinSize = bridge.selRegisterName(
			toCString("setContentMinSize:"),
		);

		if (
			!selAlloc ||
			!selInit ||
			!selDrain ||
			!selIsKindOfClass ||
			!selMethodSignature ||
			!selInvocationWithSig ||
			!selSetTarget ||
			!selSetSelector ||
			!selSetArgumentAtIndex ||
			!selRetainArguments ||
			!selPerformOnMain ||
			!selInvoke ||
			!selSetMinSize ||
			!selSetContentMinSize
		) {
			return false;
		}

		if (
			!bridge.classGetClassMethod(poolClass, selAlloc) ||
			!bridge.classGetInstanceMethod(poolClass, selInit) ||
			!bridge.classGetInstanceMethod(poolClass, selDrain)
		) {
			return false;
		}

		const allocatedPool = bridge.msgSendPtr0(poolClass, selAlloc);
		if (!allocatedPool) return false;
		const pool = bridge.msgSendPtr0(allocatedPool, selInit);
		if (!pool) return false;

		try {
			const targetPtr = toFFIPointer(windowPtr);
			const windowClass = bridge.objectGetClass(targetPtr);
			if (!windowClass) return false;
			if (!bridge.classGetInstanceMethod(windowClass, selIsKindOfClass)) {
				return false;
			}
			if (!bridge.msgSendBool1(targetPtr, selIsKindOfClass, nsWindowClass)) {
				return false;
			}
			if (!bridge.classGetInstanceMethod(windowClass, selMethodSignature)) {
				return false;
			}
			if (
				!bridge.classGetClassMethod(nsInvocationClass, selInvocationWithSig)
			) {
				return false;
			}

			const sizeBuffer = new Float64Array([minSize.width, minSize.height]);
			const sizePtr = ptr(sizeBuffer);

			const scheduleSizeSelector = (selector: FFIPointer): boolean => {
				if (!bridge.classGetInstanceMethod(windowClass, selector)) {
					return false;
				}
				const signature = bridge.msgSendPtr1(
					targetPtr,
					selMethodSignature,
					selector,
				);
				if (!signature) return false;

				const invocation = bridge.msgSendPtr1(
					nsInvocationClass,
					selInvocationWithSig,
					signature,
				);
				if (!invocation) return false;

				const invocationClass = bridge.objectGetClass(invocation);
				if (!invocationClass) return false;
				if (
					!bridge.classGetInstanceMethod(invocationClass, selSetTarget) ||
					!bridge.classGetInstanceMethod(invocationClass, selSetSelector) ||
					!bridge.classGetInstanceMethod(
						invocationClass,
						selSetArgumentAtIndex,
					) ||
					!bridge.classGetInstanceMethod(invocationClass, selRetainArguments) ||
					!bridge.classGetInstanceMethod(invocationClass, selPerformOnMain) ||
					!bridge.classGetInstanceMethod(invocationClass, selInvoke)
				) {
					return false;
				}

				bridge.msgSendVoid1(invocation, selSetTarget, targetPtr);
				bridge.msgSendVoid1(invocation, selSetSelector, selector);
				bridge.msgSendSetArg(invocation, selSetArgumentAtIndex, sizePtr, 2);
				bridge.msgSendVoid0(invocation, selRetainArguments);
				bridge.msgSendPerformOnMain(
					invocation,
					selPerformOnMain,
					selInvoke,
					null,
					false,
				);
				return true;
			};

			const minSizeApplied = scheduleSizeSelector(selSetMinSize);
			const contentMinSizeApplied = scheduleSizeSelector(selSetContentMinSize);
			// Keep the backing TypedArray live until retainArguments copies CGSize bytes.
			if (sizeBuffer.byteLength === 0) return false;
			return minSizeApplied && contentMinSizeApplied;
		} finally {
			bridge.msgSendVoid0(pool, selDrain);
		}
	} catch {
		return false;
	}
}

export function attachWindowMinSizeGuard(
	win: MinSizeGuardWindow,
	minSize: WindowSize = DEFAULT_MIN_WINDOW_SIZE,
): boolean {
	const nativeApplied = win.ptr
		? applyMacOSWindowMinSize(win.ptr, minSize)
		: false;

	let activeClampTarget: WindowSize | null = null;
	const applyClampIfNeeded = (width: number, height: number) => {
		const clamped = computeClampedWindowSize(width, height, minSize);
		if (!clamped) return;
		if (
			activeClampTarget &&
			activeClampTarget.width === clamped.width &&
			activeClampTarget.height === clamped.height
		) {
			return;
		}
		activeClampTarget = clamped;
		try {
			win.setSize(clamped.width, clamped.height);
		} finally {
			activeClampTarget = null;
		}
	};

	try {
		const initialSize = win.getSize?.();
		if (
			initialSize &&
			typeof initialSize.width === "number" &&
			typeof initialSize.height === "number"
		) {
			applyClampIfNeeded(initialSize.width, initialSize.height);
		}
	} catch {
		// Ignore getSize failures if the native window handle is not ready yet.
	}

	win.on("resize", (event) => {
		const data = (
			event as { data?: { width?: unknown; height?: unknown } } | undefined
		)?.data;
		const width = data?.width;
		const height = data?.height;
		if (typeof width !== "number" || typeof height !== "number") return;
		applyClampIfNeeded(width, height);
	});

	return nativeApplied;
}
