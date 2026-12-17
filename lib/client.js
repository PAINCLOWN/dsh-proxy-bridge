window.__ModuleLoader__.load({
  id: "@painclown/dsh-proxy-bridge",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
//#region \0rolldown/runtime.js
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
	if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
		key = keys[i];
		if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
			get: ((k) => from[k]).bind(null, key),
			enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
		});
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));
//#endregion
let react = require("react");
react = __toESM(react, 1);
let react_jsx_runtime = require("react/jsx-runtime");
//#region src/client/bridge-card.tsx
/**
* The proxy bridge configuration card for the DSH Plugins page.
* Supports Chinese / English bilingual switching.
*
* @module @painclown/dsh-proxy-bridge/client/bridge-card
*/
const T = {
	en: {
		title: "Proxy Bridge",
		subtitle: "Lightweight reverse proxy for nginx → DSH. Relays HTTP + WebSocket without the same-site fence that breaks WS through nginx.",
		basic: "Basic",
		bridgePort: "Bridge port",
		dshPort: "DSH port",
		password: "Password (optional, min 8 chars)",
		passwordPlaceholder: "Leave empty for no password",
		dshSecret: "DSH secret (auto-inject auth cookies)",
		dshSecretPlaceholder: "Base64url DSH browser-session secret",
		tls: "TLS",
		enableTls: "Enable self-signed TLS",
		sanHosts: "SAN hosts (comma-separated)",
		sanHostsPlaceholder: "dsh.example.com, 192.168.1.100",
		certValidity: "Cert validity (days)",
		lan: "LAN",
		lanCidrs: "LAN CIDRs (comma-separated)",
		lanCidrsPlaceholder: "192.168.0.0/16, 10.0.0.0/8",
		lanPasswordless: "LAN passwordless (skip login for LAN / loopback)",
		websocket: "WebSocket",
		wsPaths: "WS path whitelist (comma-separated; empty = allow all)",
		wsPathsPlaceholder: "/api/remote.mux",
		enable: "Enable",
		enabled: "✓ Enabled",
		disable: "Disable",
		saveConfig: "Save Config",
		saving: "Saving…",
		running: "Running",
		stopped: "Stopped",
		ok: "OK",
		failed: "Failed",
		error: "Error"
	},
	zh: {
		title: "代理桥",
		subtitle: "轻量级反向代理，用于 nginx → DSH。中继 HTTP + WebSocket，避免 nginx 同源策略导致的 WS 中断。",
		basic: "基础配置",
		bridgePort: "桥端口",
		dshPort: "DSH 端口",
		password: "密码（可选，至少 8 位）",
		passwordPlaceholder: "留空则不设密码",
		dshSecret: "DSH 密钥（自动注入认证 Cookie）",
		dshSecretPlaceholder: "Base64url 编码的 DSH 浏览器会话密钥",
		tls: "TLS",
		enableTls: "启用自签名 TLS",
		sanHosts: "SAN 主机（逗号分隔）",
		sanHostsPlaceholder: "dsh.example.com, 192.168.1.100",
		certValidity: "证书有效期（天）",
		lan: "局域网",
		lanCidrs: "局域网 CIDR（逗号分隔）",
		lanCidrsPlaceholder: "192.168.0.0/16, 10.0.0.0/8",
		lanPasswordless: "局域网免密（LAN / 回环地址跳过登录）",
		websocket: "WebSocket",
		wsPaths: "WS 路径白名单（逗号分隔；留空 = 允许全部）",
		wsPathsPlaceholder: "/api/remote.mux",
		enable: "启用",
		enabled: "✓ 已启用",
		disable: "停用",
		saveConfig: "保存配置",
		saving: "保存中…",
		running: "运行中",
		stopped: "已停止",
		ok: "成功",
		failed: "失败",
		error: "错误"
	}
};
function inputValue(e) {
	return e.target.value;
}
function checkedValue(e) {
	return e.target.checked;
}
const C = {
	bg: "var(--dsw-alias-bg-layer-2, #131a28)",
	bgSection: "var(--dsw-alias-bg-layer-1, #0f1520)",
	bgInput: "var(--dsw-alias-bg-layer-3, #182030)",
	border: "var(--dsw-alias-border-l2, #253040)",
	borderFocus: "var(--dsw-alias-brand-primary, #3b82f6)",
	text: "var(--dsw-alias-label-primary, #e2e8f0)",
	textDim: "var(--dsw-alias-label-secondary, #94a3b8)",
	textFaint: "var(--dsw-alias-label-tertiary, #64748b)",
	accent: "var(--dsw-alias-brand-primary, #3b82f6)",
	accentSoft: "var(--dsw-alias-brand-primary, #3b82f6)18",
	success: "var(--dsw-alias-state-success-primary, #22c55e)",
	successSoft: "var(--dsw-alias-state-success-primary, #22c55e)18",
	danger: "var(--dsw-alias-state-error-primary, #ef4444)",
	dangerSoft: "var(--dsw-alias-state-error-primary, #ef4444)18",
	warn: "var(--dsw-alias-state-warn-primary, #f59e0b)",
	warnSoft: "var(--dsw-alias-state-warn-primary, #f59e0b)18"
};
const S = {
	card: {
		padding: 0,
		fontFamily: "system-ui, -apple-system, sans-serif",
		background: C.bg,
		borderRadius: 12,
		border: `1px solid ${C.border}`,
		overflow: "hidden"
	},
	header: {
		padding: "20px 24px",
		background: `linear-gradient(135deg, ${C.accentSoft}, transparent 60%)`,
		borderBottom: `1px solid ${C.border}`
	},
	headerRow: {
		display: "flex",
		alignItems: "center",
		gap: 12
	},
	title: {
		margin: 0,
		fontSize: 18,
		fontWeight: 700,
		color: C.text,
		letterSpacing: "-0.02em"
	},
	subtitle: {
		margin: "6px 0 0",
		fontSize: 13,
		color: C.textDim,
		lineHeight: 1.5
	},
	body: {
		padding: "20px 24px",
		display: "flex",
		flexDirection: "column",
		gap: 16
	},
	section: {
		background: C.bgSection,
		borderRadius: 10,
		border: `1px solid ${C.border}`,
		overflow: "hidden"
	},
	sectionHeader: {
		display: "flex",
		alignItems: "center",
		gap: 8,
		padding: "10px 16px",
		borderBottom: `1px solid ${C.border}`,
		background: `${C.accent}08`
	},
	sectionIcon: {
		fontSize: 14,
		width: 24,
		height: 24,
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
		borderRadius: 6,
		background: C.accentSoft,
		color: C.accent
	},
	sectionTitle: {
		fontSize: 13,
		fontWeight: 600,
		color: C.text,
		letterSpacing: "0.01em"
	},
	sectionBody: {
		padding: "14px 16px",
		display: "flex",
		flexDirection: "column",
		gap: 12
	},
	field: {
		display: "flex",
		flexDirection: "column",
		gap: 4
	},
	fieldRow: {
		display: "grid",
		gridTemplateColumns: "1fr 1fr",
		gap: 12
	},
	label: {
		fontSize: 12,
		fontWeight: 500,
		color: C.textDim
	},
	input: {
		width: "100%",
		padding: "8px 12px",
		fontSize: 13,
		color: C.text,
		background: C.bgInput,
		border: `1px solid ${C.border}`,
		borderRadius: 8,
		outline: "none",
		transition: "border-color 0.2s, box-shadow 0.2s"
	},
	checkbox: {
		display: "flex",
		alignItems: "center",
		gap: 8,
		fontSize: 13,
		color: C.text,
		cursor: "pointer"
	},
	checkboxInput: {
		width: 16,
		height: 16,
		accentColor: C.accent,
		cursor: "pointer"
	},
	actions: {
		display: "flex",
		gap: 8,
		padding: "16px 24px",
		borderTop: `1px solid ${C.border}`,
		background: C.bgSection
	},
	btn: {
		padding: "8px 20px",
		fontSize: 13,
		fontWeight: 600,
		borderRadius: 8,
		border: "none",
		cursor: "pointer",
		transition: "opacity 0.2s, transform 0.1s",
		letterSpacing: "0.01em"
	},
	status: {
		padding: "10px 24px",
		fontSize: 12,
		fontFamily: "ui-monospace, monospace",
		borderTop: `1px solid ${C.border}`
	},
	langToggle: {
		display: "flex",
		gap: 0,
		borderRadius: 6,
		overflow: "hidden",
		border: `1px solid ${C.border}`
	},
	langBtn: (active) => ({
		padding: "3px 10px",
		fontSize: 11,
		fontWeight: 600,
		border: "none",
		cursor: "pointer",
		transition: "background 0.2s, color 0.2s",
		background: active ? C.accent : "transparent",
		color: active ? "#fff" : C.textDim
	})
};
function BridgeCard(props) {
	const bridge = props.ctx?.remote?.bridge;
	const [lang, setLang] = (0, react.useState)(() => {
		try {
			return localStorage.getItem("dsh-bridge-lang") || "zh";
		} catch {
			return "zh";
		}
	});
	const [enabled, setEnabled] = (0, react.useState)(false);
	const [port, setPort] = (0, react.useState)(3083);
	const [dshPort, setDshPort] = (0, react.useState)(3080);
	const [password, setPassword] = (0, react.useState)("");
	const [dshSecret, setDshSecret] = (0, react.useState)("");
	const [tlsEnabled, setTlsEnabled] = (0, react.useState)(false);
	const [tlsHosts, setTlsHosts] = (0, react.useState)("");
	const [tlsDays, setTlsDays] = (0, react.useState)(365);
	const [lanCidrs, setLanCidrs] = (0, react.useState)("");
	const [lanPasswordless, setLanPasswordless] = (0, react.useState)(false);
	const [wsPaths, setWsPaths] = (0, react.useState)("/api/remote.mux");
	const [status, setStatus] = (0, react.useState)("");
	const [bridgeStatus, setBridgeStatus] = (0, react.useState)(null);
	const [busy, setBusy] = (0, react.useState)(false);
	const [version, setVersion] = (0, react.useState)(void 0);
	const t = T[lang];
	const switchLang = (0, react.useCallback)((l) => {
		setLang(l);
		try {
			localStorage.setItem("dsh-bridge-lang", l);
		} catch {}
	}, []);
	const loadedRef = (0, react.useRef)(false);
	(0, react.useEffect)(() => {
		if (!bridge) return;
		let cancelled = false;
		const poll = async () => {
			try {
				const [st, cfg] = await Promise.all([bridge.status(), bridge.getConfig()]);
				if (cancelled) return;
				setBridgeStatus(st);
				if (!loadedRef.current) {
					loadedRef.current = true;
					setEnabled(cfg.enabled);
					setPort(cfg.port);
					setDshPort(cfg.dshPort);
					setTlsEnabled(cfg.tlsEnabled);
					setTlsDays(cfg.tlsDays);
					setTlsHosts(cfg.tlsHosts.join(", "));
					setLanCidrs(cfg.lanCidrs.join(", "));
					setLanPasswordless(cfg.lanPasswordless);
					setWsPaths(cfg.wsPaths.join(", "));
					setVersion(cfg.version);
				}
			} catch {}
		};
		poll();
		const timer = setInterval(() => void poll(), 5e3);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [bridge]);
	const runBridge = (0, react.useCallback)(async (fn) => {
		setBusy(true);
		try {
			await fn();
			setStatus(t.ok);
		} catch (err) {
			setStatus(`${t.error}: ${String(err)}`);
		} finally {
			setBusy(false);
		}
	}, [t]);
	const handleEnable = (0, react.useCallback)(() => {
		setEnabled(true);
		runBridge(() => bridge?.enable(port, dshPort) ?? Promise.resolve());
	}, [
		runBridge,
		bridge,
		port,
		dshPort
	]);
	const handleDisable = (0, react.useCallback)(() => {
		setEnabled(false);
		runBridge(() => bridge?.disable() ?? Promise.resolve());
	}, [runBridge, bridge]);
	const handleSave = (0, react.useCallback)(() => {
		const updates = {
			port,
			dshPort
		};
		if (password) updates.password = password;
		if (dshSecret) updates.dshSecret = dshSecret;
		updates.tlsEnabled = tlsEnabled;
		if (tlsHosts) updates.tlsHosts = tlsHosts.split(",").map((s) => s.trim()).filter(Boolean);
		updates.tlsDays = tlsDays;
		if (lanCidrs) updates.lanCidrs = lanCidrs.split(",").map((s) => s.trim()).filter(Boolean);
		updates.lanPasswordless = lanPasswordless;
		updates.wsPaths = wsPaths.split(",").map((s) => s.trim()).filter(Boolean);
		runBridge(() => bridge?.updateConfig(updates) ?? Promise.resolve());
	}, [
		runBridge,
		bridge,
		port,
		dshPort,
		password,
		dshSecret,
		tlsEnabled,
		tlsHosts,
		tlsDays,
		lanCidrs,
		lanPasswordless,
		wsPaths
	]);
	const statusBadge = bridgeStatus && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
		style: {
			fontSize: 11,
			fontWeight: 600,
			padding: "3px 10px",
			borderRadius: 20,
			background: bridgeStatus.running ? C.successSoft : `${C.textFaint}18`,
			color: bridgeStatus.running ? C.success : C.textFaint,
			display: "inline-flex",
			alignItems: "center",
			gap: 5,
			letterSpacing: "0.02em"
		},
		children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { style: {
			width: 6,
			height: 6,
			borderRadius: "50%",
			background: bridgeStatus.running ? C.success : C.textFaint,
			animation: bridgeStatus.running ? "pulse 2s infinite" : "none"
		} }), bridgeStatus.running ? t.running : t.stopped]
	});
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
		style: S.card,
		children: [
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: S.header,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					style: S.headerRow,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: {
								width: 36,
								height: 36,
								borderRadius: 10,
								background: `linear-gradient(135deg, ${C.accent}, ${C.accent}88)`,
								display: "flex",
								alignItems: "center",
								justifyContent: "center",
								fontSize: 16,
								color: "#fff",
								fontWeight: 700
							},
							children: "⇌"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: { flex: 1 },
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: {
									display: "flex",
									alignItems: "center",
									gap: 10
								},
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
										style: S.title,
										children: t.title
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										style: {
											fontSize: 10,
											fontWeight: 600,
											padding: "2px 7px",
											borderRadius: 4,
											background: C.accentSoft,
											color: C.accent,
											fontFamily: "ui-monospace, monospace",
											letterSpacing: "0.03em"
										},
										children: ["v", version ?? "…"]
									}),
									statusBadge
								]
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.langToggle,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								onClick: () => switchLang("zh"),
								style: S.langBtn(lang === "zh"),
								title: "中文",
								children: "中"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								onClick: () => switchLang("en"),
								style: S.langBtn(lang === "en"),
								title: "English",
								children: "EN"
							})]
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					style: S.subtitle,
					children: t.subtitle
				})]
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: S.body,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: S.section,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionHeader,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: S.sectionIcon,
								children: "⚙"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								style: S.sectionTitle,
								children: t.basic
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionBody,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: S.fieldRow,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: S.field,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											style: S.label,
											children: t.bridgePort
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											type: "number",
											value: port,
											min: 1,
											max: 65535,
											onChange: (e) => setPort(Number(inputValue(e))),
											style: S.input
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: S.field,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											style: S.label,
											children: t.dshPort
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											type: "number",
											value: dshPort,
											min: 1,
											max: 65535,
											onChange: (e) => setDshPort(Number(inputValue(e))),
											style: S.input
										})]
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: S.field,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										style: S.label,
										children: t.password
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "password",
										value: password,
										placeholder: t.passwordPlaceholder,
										onChange: (e) => setPassword(inputValue(e)),
										style: S.input
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: S.field,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										style: S.label,
										children: t.dshSecret
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "password",
										value: dshSecret,
										placeholder: t.dshSecretPlaceholder,
										onChange: (e) => setDshSecret(inputValue(e)),
										style: S.input
									})]
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: S.section,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionHeader,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									...S.sectionIcon,
									background: C.warnSoft,
									color: C.warn
								},
								children: "🔒"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								style: S.sectionTitle,
								children: t.tls
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionBody,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								style: S.checkbox,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "checkbox",
									checked: tlsEnabled,
									onChange: (e) => setTlsEnabled(checkedValue(e)),
									style: S.checkboxInput
								}), t.enableTls]
							}), tlsEnabled && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: S.field,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
									style: S.label,
									children: t.sanHosts
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "text",
									value: tlsHosts,
									placeholder: t.sanHostsPlaceholder,
									onChange: (e) => setTlsHosts(inputValue(e)),
									style: S.input
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: S.field,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
									style: S.label,
									children: t.certValidity
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "number",
									value: tlsDays,
									min: 1,
									max: 3650,
									onChange: (e) => setTlsDays(Number(inputValue(e))),
									style: S.input
								})]
							})] })]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: S.section,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionHeader,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									...S.sectionIcon,
									background: C.successSoft,
									color: C.success
								},
								children: "📡"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								style: S.sectionTitle,
								children: t.lan
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionBody,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: S.field,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
									style: S.label,
									children: t.lanCidrs
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "text",
									value: lanCidrs,
									placeholder: t.lanCidrsPlaceholder,
									onChange: (e) => setLanCidrs(inputValue(e)),
									style: S.input
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								style: S.checkbox,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "checkbox",
									checked: lanPasswordless,
									onChange: (e) => setLanPasswordless(checkedValue(e)),
									style: S.checkboxInput
								}), t.lanPasswordless]
							})]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: S.section,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: S.sectionHeader,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									...S.sectionIcon,
									background: C.dangerSoft,
									color: C.danger
								},
								children: "⚡"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								style: S.sectionTitle,
								children: t.websocket
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: S.sectionBody,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: S.field,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
									style: S.label,
									children: t.wsPaths
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "text",
									value: wsPaths,
									placeholder: t.wsPathsPlaceholder,
									onChange: (e) => setWsPaths(inputValue(e)),
									style: S.input
								})]
							})
						})]
					})
				]
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: S.actions,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						onClick: handleEnable,
						disabled: busy || enabled,
						style: {
							...S.btn,
							background: enabled ? `${C.textFaint}18` : `linear-gradient(135deg, ${C.accent}, ${C.accent}cc)`,
							color: enabled ? C.textFaint : "#fff",
							cursor: busy ? "wait" : enabled ? "default" : "pointer",
							opacity: busy ? .7 : 1
						},
						children: enabled ? t.enabled : t.enable
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						onClick: handleDisable,
						disabled: busy || !enabled,
						style: {
							...S.btn,
							background: C.dangerSoft,
							color: C.danger,
							cursor: busy ? "wait" : enabled ? "pointer" : "default",
							opacity: busy || !enabled ? .5 : 1
						},
						children: t.disable
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						onClick: handleSave,
						disabled: busy,
						style: {
							...S.btn,
							background: C.bgInput,
							color: C.text,
							border: `1px solid ${C.border}`,
							cursor: busy ? "wait" : "pointer",
							opacity: busy ? .7 : 1,
							marginLeft: "auto"
						},
						children: busy ? t.saving : t.saveConfig
					})
				]
			}),
			status && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				style: {
					...S.status,
					color: status.startsWith(t.error) ? C.danger : C.success,
					background: status.startsWith(t.error) ? C.dangerSoft : C.successSoft
				},
				children: status
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
        input:focus {
          border-color: ${C.borderFocus} !important;
          box-shadow: 0 0 0 3px ${C.accent}20 !important;
        }
        input::placeholder {
          color: ${C.textFaint};
        }
      ` })
		]
	});
}
//#endregion
//#region src/client/index.ts
/**
* Client entry point for the DSH proxy bridge plugin.
* Registers the config card on the DSH Plugins page (Installed plugins section).
*
* @module @painclown/dsh-proxy-bridge/client
*/
const inject = ["slots"];
function apply(ctx) {
	ctx.slots.inject("plugins.bundle.config", () => {
		const Card = (props) => react.default.createElement(BridgeCard, {
			...props,
			ctx
		});
		ctx.slots.register({
			name: "plugins.bundle.config",
			key: "@painclown/dsh-proxy-bridge"
		}, Card);
	});
}
//#endregion
exports.apply = apply;
exports.inject = inject;

    return module.exports;
  }
});
