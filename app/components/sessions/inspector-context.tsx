import { createContext, useContext } from "react";

const InspectorPushHistoryContext = createContext(false);

export const InspectorPushHistoryProvider =
	InspectorPushHistoryContext.Provider;

export function useInspectorPushHistory(): boolean {
	return useContext(InspectorPushHistoryContext);
}
