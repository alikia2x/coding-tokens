import type { AppLocale, TrayResetTimeStyle } from "@shared/types";

export interface TrayStrings {
	hideDashboard: string;
	showDashboard: string;
	openQuotas: string;
	menuBarSettings: string;
	refreshQuotas: string;
	refreshingQuotas: string;
	refreshNow: string;
	quitApp: string;
	noActiveTools: string;
	percentLeft: (percent: number) => string;
	percentUsed: (percent: number) => string;
	clockReset: (clockTime: string) => string;
	amountLeft: (formatted: string) => string;
	amountUsed: (formatted: string) => string;
	outdated: string;
	extraUsage: string;
	enabled: string;
	unlimited: string;
	states: {
		discontinued: string;
		expired: string;
		refreshPending: string;
		rateLimited: string;
		unavailable: string;
		notConfigured: string;
		ready: string;
	};
	windowLabels: Record<string, string>;
	reset: {
		soon: string;
		underMinute: string;
		minutes: (minutes: number) => string;
		hours: (hours: number, minutes: number) => string;
		days: (days: number, hours: number) => string;
	};
}

export const TRAY_STRINGS: Record<AppLocale, TrayStrings> = {
	en: {
		hideDashboard: "Hide Main Window",
		showDashboard: "Show Main Window",
		openQuotas: "Open Quotas",
		menuBarSettings: "Menu Bar Settings...",
		refreshQuotas: "Refresh Quotas",
		refreshingQuotas: "Refreshing Quotas...",
		refreshNow: "Refresh Now",
		quitApp: "Quit Coding Tokens",
		noActiveTools: "No quotas to show",
		percentLeft: (percent) => `${percent}% left`,
		percentUsed: (percent) => `${percent}% used`,
		clockReset: (clockTime) =>
			clockTime.includes(" ")
				? `Resets ${clockTime}`
				: `Resets at ${clockTime}`,
		amountLeft: (formatted) => `${formatted} left`,
		amountUsed: (formatted) => `${formatted} used`,
		outdated: "Outdated",
		extraUsage: "Extra usage",
		enabled: "Enabled",
		unlimited: "Unlimited",
		states: {
			discontinued: "Discontinued",
			expired: "Sign-in expired",
			refreshPending: "Waiting for refresh",
			rateLimited: "Rate limited",
			unavailable: "Unavailable",
			notConfigured: "Not configured",
			ready: "Ready",
		},
		windowLabels: {
			"5-hour session": "5-hour session",
			Weekly: "Weekly",
			"Monthly credits": "Monthly credits",
			"Plan usage": "Plan usage",
			Premium: "Premium",
			Chat: "Chat",
			"Edit predictions": "Edit predictions",
			Daily: "Daily",
			"Gemini (5h)": "Gemini (5h)",
			"Gemini (Weekly)": "Gemini (Weekly)",
			"Claude & GPT (5h)": "Claude & GPT (5h)",
			"Claude & GPT (Weekly)": "Claude & GPT (Weekly)",
		},
		reset: {
			soon: "Resets soon",
			underMinute: "Resets in <1m",
			minutes: (minutes) => `Resets in ${minutes}m`,
			hours: (hours, minutes) =>
				minutes > 0 ? `Resets in ${hours}h ${minutes}m` : `Resets in ${hours}h`,
			days: (days, hours) =>
				hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`,
		},
	},
	"zh-CN": {
		hideDashboard: "隐藏主窗口",
		showDashboard: "显示主窗口",
		openQuotas: "查看额度",
		menuBarSettings: "菜单栏设置...",
		refreshQuotas: "刷新额度",
		refreshingQuotas: "正在刷新额度...",
		refreshNow: "立即刷新",
		quitApp: "退出 Coding Tokens",
		noActiveTools: "暂无可显示的额度",
		percentLeft: (percent) => `剩余 ${percent}%`,
		percentUsed: (percent) => `已用 ${percent}%`,
		clockReset: (clockTime) => `将于 ${clockTime} 重置`,
		amountLeft: (formatted) => `剩余 ${formatted}`,
		amountUsed: (formatted) => `已用 ${formatted}`,
		outdated: "待更新",
		extraUsage: "额外用量",
		enabled: "已启用",
		unlimited: "不限额",
		states: {
			discontinued: "已停止支持",
			expired: "登录已过期",
			refreshPending: "等待刷新",
			rateLimited: "触发限流",
			unavailable: "暂不可用",
			notConfigured: "未配置",
			ready: "正常",
		},
		windowLabels: {
			"5-hour session": "5 小时会话",
			Weekly: "每周限额",
			"Monthly credits": "月度额度",
			"Plan usage": "套餐用量",
			Premium: "高级请求",
			Chat: "对话额度",
			"Edit predictions": "编辑预测",
			Daily: "每日限额",
			"Gemini (5h)": "Gemini 5 小时",
			"Gemini (Weekly)": "Gemini 每周",
			"Claude & GPT (5h)": "Claude 与 GPT 5 小时",
			"Claude & GPT (Weekly)": "Claude 与 GPT 每周",
		},
		reset: {
			soon: "即将重置",
			underMinute: "不到 1 分钟后重置",
			minutes: (minutes) => `${minutes} 分钟后重置`,
			hours: (hours, minutes) =>
				minutes > 0
					? `${hours} 小时 ${minutes} 分钟后重置`
					: `${hours} 小时后重置`,
			days: (days, hours) =>
				hours > 0 ? `${days} 天 ${hours} 小时后重置` : `${days} 天后重置`,
		},
	},
	"zh-TW": {
		hideDashboard: "隱藏主視窗",
		showDashboard: "顯示主視窗",
		openQuotas: "查看額度",
		menuBarSettings: "選單列設定...",
		refreshQuotas: "重新整理額度",
		refreshingQuotas: "正在重新整理額度...",
		refreshNow: "立即重新整理",
		quitApp: "結束 Coding Tokens",
		noActiveTools: "目前沒有可顯示的額度",
		percentLeft: (percent) => `剩餘 ${percent}%`,
		percentUsed: (percent) => `已用 ${percent}%`,
		clockReset: (clockTime) => `將於 ${clockTime} 重置`,
		amountLeft: (formatted) => `剩餘 ${formatted}`,
		amountUsed: (formatted) => `已用 ${formatted}`,
		outdated: "待更新",
		extraUsage: "額外用量",
		enabled: "已啟用",
		unlimited: "不限額",
		states: {
			discontinued: "已停止支援",
			expired: "登入已過期",
			refreshPending: "等待重新整理",
			rateLimited: "觸發限流",
			unavailable: "暫不可用",
			notConfigured: "未設定",
			ready: "正常",
		},
		windowLabels: {
			"5-hour session": "5 小時工作階段",
			Weekly: "每週限額",
			"Monthly credits": "月度額度",
			"Plan usage": "方案用量",
			Premium: "進階請求",
			Chat: "對話額度",
			"Edit predictions": "編輯預測",
			Daily: "每日限額",
			"Gemini (5h)": "Gemini 5 小時",
			"Gemini (Weekly)": "Gemini 每週",
			"Claude & GPT (5h)": "Claude 與 GPT 5 小時",
			"Claude & GPT (Weekly)": "Claude 與 GPT 每週",
		},
		reset: {
			soon: "即將重置",
			underMinute: "不到 1 分鐘後重置",
			minutes: (minutes) => `${minutes} 分鐘後重置`,
			hours: (hours, minutes) =>
				minutes > 0
					? `${hours} 小時 ${minutes} 分鐘後重置`
					: `${hours} 小時後重置`,
			days: (days, hours) =>
				hours > 0 ? `${days} 天 ${hours} 小時後重置` : `${days} 天後重置`,
		},
	},
	ja: {
		hideDashboard: "メインウインドウを隠す",
		showDashboard: "メインウインドウを表示",
		openQuotas: "クォータを表示",
		menuBarSettings: "メニューバーの設定...",
		refreshQuotas: "クォータを更新",
		refreshingQuotas: "クォータを更新中...",
		refreshNow: "今すぐ更新",
		quitApp: "Coding Tokens を終了",
		noActiveTools: "表示できるクォータがありません",
		percentLeft: (percent) => `残り ${percent}%`,
		percentUsed: (percent) => `${percent}% 使用済み`,
		clockReset: (clockTime) => `${clockTime} にリセット`,
		amountLeft: (formatted) => `残り ${formatted}`,
		amountUsed: (formatted) => `${formatted} 使用済み`,
		outdated: "更新待ち",
		extraUsage: "追加利用",
		enabled: "有効",
		unlimited: "無制限",
		states: {
			discontinued: "提供終了",
			expired: "サインイン期限切れ",
			refreshPending: "更新待ち",
			rateLimited: "レート制限中",
			unavailable: "利用不可",
			notConfigured: "未設定",
			ready: "正常",
		},
		windowLabels: {
			"5-hour session": "5時間セッション",
			Weekly: "週間上限",
			"Monthly credits": "月間クレジット",
			"Plan usage": "プラン利用量",
			Premium: "プレミアム",
			Chat: "チャット",
			"Edit predictions": "編集予測",
			Daily: "1日上限",
			"Gemini (5h)": "Gemini 5時間",
			"Gemini (Weekly)": "Gemini 週間",
			"Claude & GPT (5h)": "Claude と GPT 5時間",
			"Claude & GPT (Weekly)": "Claude と GPT 週間",
		},
		reset: {
			soon: "まもなくリセット",
			underMinute: "1分未満でリセット",
			minutes: (minutes) => `${minutes}分後にリセット`,
			hours: (hours, minutes) =>
				minutes > 0
					? `${hours}時間${minutes}分後にリセット`
					: `${hours}時間後にリセット`,
			days: (days, hours) =>
				hours > 0
					? `${days}日${hours}時間後にリセット`
					: `${days}日後にリセット`,
		},
	},
	ko: {
		hideDashboard: "기본 창 숨기기",
		showDashboard: "기본 창 표시",
		openQuotas: "할당량 보기",
		menuBarSettings: "메뉴 막대 설정...",
		refreshQuotas: "할당량 새로고침",
		refreshingQuotas: "할당량 새로고침 중...",
		refreshNow: "지금 새로고침",
		quitApp: "Coding Tokens 종료",
		noActiveTools: "표시할 할당량이 없습니다",
		percentLeft: (percent) => `${percent}% 남음`,
		percentUsed: (percent) => `${percent}% 사용됨`,
		clockReset: (clockTime) => `${clockTime}에 초기화`,
		amountLeft: (formatted) => `${formatted} 남음`,
		amountUsed: (formatted) => `${formatted} 사용됨`,
		outdated: "업데이트 필요",
		extraUsage: "추가 사용량",
		enabled: "활성화됨",
		unlimited: "무제한",
		states: {
			discontinued: "지원 종료",
			expired: "로그인 만료됨",
			refreshPending: "새로고침 대기 중",
			rateLimited: "요청 한도 초과",
			unavailable: "사용 불가",
			notConfigured: "미설정",
			ready: "정상",
		},
		windowLabels: {
			"5-hour session": "5시간 세션",
			Weekly: "주간 한도",
			"Monthly credits": "월간 크레딧",
			"Plan usage": "플랜 사용량",
			Premium: "프리미엄",
			Chat: "채팅",
			"Edit predictions": "편집 예측",
			Daily: "일간 한도",
			"Gemini (5h)": "Gemini 5시간",
			"Gemini (Weekly)": "Gemini 주간",
			"Claude & GPT (5h)": "Claude 및 GPT 5시간",
			"Claude & GPT (Weekly)": "Claude 및 GPT 주간",
		},
		reset: {
			soon: "곧 초기화",
			underMinute: "1분 미만 후 초기화",
			minutes: (minutes) => `${minutes}분 후 초기화`,
			hours: (hours, minutes) =>
				minutes > 0
					? `${hours}시간 ${minutes}분 후 초기화`
					: `${hours}시간 후 초기화`,
			days: (days, hours) =>
				hours > 0 ? `${days}일 ${hours}시간 후 초기화` : `${days}일 후 초기화`,
		},
	},
	de: {
		hideDashboard: "Hauptfenster ausblenden",
		showDashboard: "Hauptfenster anzeigen",
		openQuotas: "Kontingente anzeigen",
		menuBarSettings: "Einstellungen für die Menüleiste...",
		refreshQuotas: "Kontingente aktualisieren",
		refreshingQuotas: "Kontingente werden aktualisiert...",
		refreshNow: "Jetzt aktualisieren",
		quitApp: "Coding Tokens beenden",
		noActiveTools: "Keine Kontingente zum Anzeigen",
		percentLeft: (percent) => `${percent}% übrig`,
		percentUsed: (percent) => `${percent}% verbraucht`,
		clockReset: (clockTime) =>
			clockTime.includes(" ")
				? `Zurücksetzung am ${clockTime}`
				: `Zurücksetzung um ${clockTime}`,
		amountLeft: (formatted) => `${formatted} übrig`,
		amountUsed: (formatted) => `${formatted} verbraucht`,
		outdated: "Veraltet",
		extraUsage: "Zusätzliche Nutzung",
		enabled: "Aktiviert",
		unlimited: "Unbegrenzt",
		states: {
			discontinued: "Eingestellt",
			expired: "Anmeldung abgelaufen",
			refreshPending: "Warten auf Aktualisierung",
			rateLimited: "Zu viele Anfragen",
			unavailable: "Nicht verfügbar",
			notConfigured: "Nicht konfiguriert",
			ready: "Bereit",
		},
		windowLabels: {
			"5-hour session": "5-Stunden-Sitzung",
			Weekly: "Wöchentlich",
			"Monthly credits": "Monatsguthaben",
			"Plan usage": "Tarifnutzung",
			Premium: "Premium",
			Chat: "Chat",
			"Edit predictions": "Bearbeitungsvorschläge",
			Daily: "Täglich",
			"Gemini (5h)": "Gemini (5 Std.)",
			"Gemini (Weekly)": "Gemini (Wöchentlich)",
			"Claude & GPT (5h)": "Claude & GPT (5 Std.)",
			"Claude & GPT (Weekly)": "Claude & GPT (Wöchentlich)",
		},
		reset: {
			soon: "Wird bald zurückgesetzt",
			underMinute: "Zurücksetzung in <1 Min.",
			minutes: (minutes) => `Zurücksetzung in ${minutes} Min.`,
			hours: (hours, minutes) =>
				minutes > 0
					? `Zurücksetzung in ${hours} Std. ${minutes} Min.`
					: `Zurücksetzung in ${hours} Std.`,
			days: (days, hours) =>
				hours > 0
					? `Zurücksetzung in ${days} T. ${hours} Std.`
					: `Zurücksetzung in ${days} T.`,
		},
	},
	es: {
		hideDashboard: "Ocultar ventana principal",
		showDashboard: "Mostrar ventana principal",
		openQuotas: "Ver cuotas",
		menuBarSettings: "Ajustes de la barra de menús...",
		refreshQuotas: "Actualizar cuotas",
		refreshingQuotas: "Actualizando cuotas...",
		refreshNow: "Actualizar ahora",
		quitApp: "Salir de Coding Tokens",
		noActiveTools: "No hay cuotas que mostrar",
		percentLeft: (percent) => `${percent}% restante`,
		percentUsed: (percent) => `${percent}% usado`,
		clockReset: (clockTime) =>
			clockTime.includes(" ")
				? `Se reinicia el ${clockTime}`
				: `Se reinicia a las ${clockTime}`,
		amountLeft: (formatted) => `${formatted} restante`,
		amountUsed: (formatted) => `${formatted} usado`,
		outdated: "Desactualizado",
		extraUsage: "Uso adicional",
		enabled: "Activado",
		unlimited: "Ilimitado",
		states: {
			discontinued: "Descontinuado",
			expired: "Sesión expirada",
			refreshPending: "Esperando actualización",
			rateLimited: "Límite alcanzado",
			unavailable: "No disponible",
			notConfigured: "No configurado",
			ready: "Listo",
		},
		windowLabels: {
			"5-hour session": "Sesión de 5 horas",
			Weekly: "Semanal",
			"Monthly credits": "Créditos mensuales",
			"Plan usage": "Uso del plan",
			Premium: "Premium",
			Chat: "Chat",
			"Edit predictions": "Predicciones de edición",
			Daily: "Diario",
			"Gemini (5h)": "Gemini (5 h)",
			"Gemini (Weekly)": "Gemini (Semanal)",
			"Claude & GPT (5h)": "Claude y GPT (5 h)",
			"Claude & GPT (Weekly)": "Claude y GPT (Semanal)",
		},
		reset: {
			soon: "Se reinicia pronto",
			underMinute: "Se reinicia en <1 min",
			minutes: (minutes) => `Se reinicia en ${minutes} min`,
			hours: (hours, minutes) =>
				minutes > 0
					? `Se reinicia en ${hours} h ${minutes} min`
					: `Se reinicia en ${hours} h`,
			days: (days, hours) =>
				hours > 0
					? `Se reinicia en ${days} d ${hours} h`
					: `Se reinicia en ${days} d`,
		},
	},
	fr: {
		hideDashboard: "Masquer la fenêtre principale",
		showDashboard: "Afficher la fenêtre principale",
		openQuotas: "Afficher les quotas",
		menuBarSettings: "Réglages de la barre des menus...",
		refreshQuotas: "Actualiser les quotas",
		refreshingQuotas: "Actualisation des quotas...",
		refreshNow: "Actualiser maintenant",
		quitApp: "Quitter Coding Tokens",
		noActiveTools: "Aucun quota à afficher",
		percentLeft: (percent) => `${percent}% restant`,
		percentUsed: (percent) => `${percent}% utilisé`,
		clockReset: (clockTime) =>
			clockTime.includes(" ")
				? `Réinitialisation le ${clockTime}`
				: `Réinitialisation à ${clockTime}`,
		amountLeft: (formatted) => `${formatted} restant`,
		amountUsed: (formatted) => `${formatted} utilisé`,
		outdated: "Obsolète",
		extraUsage: "Utilisation supplémentaire",
		enabled: "Activé",
		unlimited: "Illimité",
		states: {
			discontinued: "Abandonné",
			expired: "Connexion expirée",
			refreshPending: "En attente d'actualisation",
			rateLimited: "Limite atteinte",
			unavailable: "Indisponible",
			notConfigured: "Non configuré",
			ready: "Prêt",
		},
		windowLabels: {
			"5-hour session": "Session de 5 heures",
			Weekly: "Hebdomadaire",
			"Monthly credits": "Crédits mensuels",
			"Plan usage": "Utilisation du forfait",
			Premium: "Premium",
			Chat: "Chat",
			"Edit predictions": "Prédictions d'édition",
			Daily: "Quotidien",
			"Gemini (5h)": "Gemini (5 h)",
			"Gemini (Weekly)": "Gemini (Hebdomadaire)",
			"Claude & GPT (5h)": "Claude et GPT (5 h)",
			"Claude & GPT (Weekly)": "Claude et GPT (Hebdomadaire)",
		},
		reset: {
			soon: "Réinitialisation imminente",
			underMinute: "Réinitialisation dans <1 min",
			minutes: (minutes) => `Réinitialisation dans ${minutes} min`,
			hours: (hours, minutes) =>
				minutes > 0
					? `Réinitialisation dans ${hours} h ${minutes} min`
					: `Réinitialisation dans ${hours} h`,
			days: (days, hours) =>
				hours > 0
					? `Réinitialisation dans ${days} j ${hours} h`
					: `Réinitialisation dans ${days} j`,
		},
	},
};

export function normalizeTrayLocale(raw?: string | null): AppLocale {
	if (!raw) return "en";
	if (Object.hasOwn(TRAY_STRINGS, raw)) return raw as AppLocale;
	const lower = raw.toLowerCase();
	if (
		lower.startsWith("zh-tw") ||
		lower.startsWith("zh-hk") ||
		lower.startsWith("zh-mo") ||
		lower.includes("hant")
	) {
		return "zh-TW";
	}
	if (lower.startsWith("zh")) return "zh-CN";
	if (lower.startsWith("ja")) return "ja";
	if (lower.startsWith("ko")) return "ko";
	if (lower.startsWith("es")) return "es";
	if (lower.startsWith("fr")) return "fr";
	if (lower.startsWith("de")) return "de";
	return "en";
}

export function getTrayStrings(locale?: string | null): TrayStrings {
	return TRAY_STRINGS[normalizeTrayLocale(locale)];
}

export function formatTrayResetCountdown(
	resetsAt: number | null,
	nowMs: number = Date.now(),
	locale: AppLocale | string = "en",
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) {
		return null;
	}
	const { reset } = getTrayStrings(locale);
	const diffMs = resetsAt - nowMs;
	if (diffMs <= 0) {
		return reset.soon;
	}
	const totalMinutes = Math.floor(diffMs / 60_000);
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
	const mins = totalMinutes % 60;

	if (days > 0) {
		return reset.days(days, hours);
	}
	if (hours > 0) {
		return reset.hours(hours, mins);
	}
	if (mins > 0) {
		return reset.minutes(mins);
	}
	return reset.underMinute;
}

const DAY_MS = 24 * 60 * 60_000;

export function formatTrayResetClock(
	resetsAt: number | null,
	nowMs: number = Date.now(),
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) {
		return null;
	}
	const date = new Date(resetsAt);
	if (Number.isNaN(date.getTime())) {
		return null;
	}
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	const timeStr = `${hh}:${mm}`;
	if (resetsAt - nowMs > DAY_MS) {
		const month = String(date.getMonth() + 1).padStart(2, "0");
		const day = String(date.getDate()).padStart(2, "0");
		return `${month}/${day} ${timeStr}`;
	}
	return timeStr;
}

export function formatCompactResetCountdown(
	resetsAt: number | null,
	nowMs: number = Date.now(),
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) {
		return null;
	}
	const diffMs = resetsAt - nowMs;
	if (diffMs <= 0) {
		return "0m";
	}
	const totalMinutes = Math.floor(diffMs / 60_000);
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
	const mins = totalMinutes % 60;

	if (days > 0) return `${days}d`;
	if (hours > 0) return `${hours}h`;
	if (mins > 0) return `${mins}m`;
	return "<1m";
}

export function formatTrayResetLabel(
	resetsAt: number | null,
	nowMs: number = Date.now(),
	locale: AppLocale | string = "en",
	style: TrayResetTimeStyle = "countdown",
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) {
		return null;
	}
	if (style === "clock") {
		const dict = getTrayStrings(locale);
		if (resetsAt - nowMs <= 0) {
			return dict.reset.soon;
		}
		const clock = formatTrayResetClock(resetsAt, nowMs);
		return clock ? dict.clockReset(clock) : null;
	}
	return formatTrayResetCountdown(resetsAt, nowMs, locale);
}
