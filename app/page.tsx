"use client";

import { useEffect, useState } from "react";
import { checkHealth, type HealthStatus } from "@/lib/health-status";

const endpoints = [
	{ method: "POST", path: "/api/analyze-packages" },
	{ method: "GET", path: "/api/package/:registry/:name" },
	{ method: "MCP", path: "/api/mcp" },
];

const extensions = [
	{
		label: "Chrome",
		href: "https://chromewebstore.google.com/detail/dep-man-repository-analyz/fdgjjpmeanbmhhejcmohnknklhhkifmo",
	},
	{
		label: "VS Code",
		href: "https://marketplace.visualstudio.com/items?itemName=AvencaDigital.dep-man-vscode",
	},
	{
		label: "Open VSX",
		href: "https://open-vsx.org/extension/AvencaDigital/dep-man-vscode",
	},
];

const css = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #000; color: #ededed; font: 15px/1.6 system-ui, sans-serif; }
main { min-height: 100svh; max-width: 620px; margin: 0 auto; padding: 48px 20px; display: flex; flex-direction: column; justify-content: center; gap: 32px; }
header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; }
h1 { margin: 0; font-size: 26px; font-weight: 600; }
.status { font-size: 13px; color: #8f8f8f; }
.status[data-state="online"] { color: #3ecf8e; }
.status[data-state="rate-limited"] { color: #fbbf24; }
.status[data-state="offline"] { color: #f87171; }
.lede { margin: 6px 0 0; color: #8f8f8f; }
ul { list-style: none; margin: 0; padding: 0; border: 1px solid #262626; border-radius: 10px; }
li { display: flex; align-items: center; gap: 12px; padding: 10px 12px; }
li + li { border-top: 1px solid #262626; }
.method { width: 38px; flex: none; font: 12px ui-monospace, monospace; color: #8f8f8f; }
code { flex: 1; min-width: 0; overflow-wrap: anywhere; font: 13px ui-monospace, monospace; }
button, nav a { border: 1px solid #262626; border-radius: 6px; background: #0a0a0a; color: inherit; text-decoration: none; cursor: pointer; }
button { flex: none; min-width: 66px; padding: 4px 8px; font-size: 12px; }
nav { display: flex; flex-wrap: wrap; gap: 8px; }
nav a { padding: 8px 14px; font-size: 14px; }
button:hover, nav a:hover { border-color: #525252; }
.coffee { align-self: flex-end; color: #8f8f8f; font-size: 13px; text-decoration: none; }
.coffee:hover { color: #ffdd00; }
`;

function CopyButton({ path }: { path: string }) {
	const [label, setLabel] = useState("Copy");
	async function copy() {
		try {
			await navigator.clipboard.writeText(window.location.origin + path);
			setLabel("Copied");
		} catch {
			setLabel("Failed");
		}
		setTimeout(() => setLabel("Copy"), 1500);
	}
	return (
		<button type="button" onClick={copy} aria-label={`Copy URL for ${path}`}>
			{label}
		</button>
	);
}

export default function Home() {
	const [status, setStatus] = useState<HealthStatus | "checking">("checking");
	useEffect(() => checkHealth(setStatus), []);

	return (
		<main>
			<style>{css}</style>
			<div>
				<header>
					<h1>Dep-Man API</h1>
					<span className="status" data-state={status} role="status">
						● {status === "rate-limited" ? "rate limited" : status}
					</span>
				</header>
				<p className="lede">Dependency analysis for npm, PyPI and pub.dev</p>
			</div>
			<ul>
				{endpoints.map(({ method, path }) => (
					<li key={path}>
						<span className="method">{method}</span>
						<code>{path}</code>
						<CopyButton path={path} />
					</li>
				))}
			</ul>
			<nav aria-label="Extensions">
				{extensions.map(({ label, href }) => (
					<a key={label} href={href} target="_blank" rel="noopener noreferrer">
						{label}
					</a>
				))}
			</nav>
			<a
				className="coffee"
				href="https://www.buymeacoffee.com/avenca.digital"
				target="_blank"
				rel="noopener noreferrer"
			>
				☕ Buy me a coffee
			</a>
		</main>
	);
}
