import { resolve } from "node:path";
import {
	type CliRenderer,
	parseColor,
	RGBA,
	type TerminalColors,
	type ThemeMode,
} from "@opentui/core";
import {
	CONNECTION_DOT,
	DEFAULT_DOUBLE_CLICK_TIMEOUT,
	DEFAULT_MYSQL_PORT,
	DEFAULT_POSTGRES_PORT,
	DEFAULT_ROW_LIMIT,
	HOME_DIRECTORY,
	MAX_PORT,
	USER_CONFIG_PATH,
} from "./consts";
import type { Icon } from "./icon";
import { logError, setLogsPath } from "./log";

const THEME_KEYS = [
	"bg",
	"fg",
	"border",
	"success",
	"danger",
	"warning",
	"accent",
	"surface",
	"scrollbar",
] as const;

// The colours of highlighted JSON in the row view.
const SYNTAX_KEYS = ["string", "number", "constant"] as const;

type ThemeKey = (typeof THEME_KEYS)[number];

type SyntaxKey = (typeof SYNTAX_KEYS)[number];

type BaseColorKey = Exclude<ThemeKey, "surface" | "scrollbar">;

export interface ThemeType {
	bg: RGBA;
	surface: RGBA;
	fg: RGBA;
	fg_inverse: RGBA;
	muted: RGBA;
	// muted blended over the background, for what's drawn straight into a
	// buffer, where the alpha would otherwise be lost.
	muted_opaque: RGBA;
	border: RGBA;
	hover: RGBA;
	selected: RGBA;
	// The selected row of the pane without the focus, drawn with normal text.
	selected_unfocused: RGBA;
	active: RGBA;
	pressed: RGBA;
	input_bg: RGBA;
	input_focused_bg: RGBA;
	transparent: RGBA;
	scrollbar_thumb: RGBA;
	scrollbar_track: RGBA;
	// The grid's thumbs, drawn as a line over its borders, so they stand out
	// from them.
	scrollbar: RGBA;
	accent: RGBA;
	// Marked grid rows, and a marked row that is also selected.
	marked: RGBA;
	marked_selected: RGBA;
	marked_selected_unfocused: RGBA;
	success: RGBA;
	success_pressed: RGBA;
	danger: RGBA;
	danger_pressed: RGBA;
	warning: RGBA;
	syntax: Record<SyntaxKey, RGBA>;
}

const SSL_MODES = [
	"disable",
	"allow",
	"prefer",
	"require",
	"verify-ca",
	"verify-full",
] as const;

export type SslMode = (typeof SSL_MODES)[number];

const DRIVERS = ["postgres", "mysql"] as const;

export type Driver = (typeof DRIVERS)[number];

interface DriverDefaults {
	port: number;
	// Used when neither the connection nor its url sets TLS.
	ssl: SslMode | null;
	// Whether the connection has to name a database.
	needsDatabase: boolean;
}

const DRIVER_DEFAULTS: Record<Driver, DriverDefaults> = {
	postgres: { port: DEFAULT_POSTGRES_PORT, ssl: null, needsDatabase: false },
	// MySQL 8 only takes a password without TLS when the client may fetch the
	// server's key, so MySQL prefers TLS, as the mysql client does. Without a
	// database, Bun connects to MySQL's own system database.
	mysql: { port: DEFAULT_MYSQL_PORT, ssl: "prefer", needsDatabase: true },
};

export interface ConnectionConfig {
	name: string;
	driver: Driver;
	url?: string;
	host?: string;
	port?: number;
	user?: string;
	password?: string;
	database?: string;
	ssl?: SslMode;
	// MySQL only. Lets the client fetch the server's key to send a password
	// without TLS, which a network attacker could replace with their own.
	allowPublicKeyRetrieval?: boolean;
	// Marked with a red dot and listed after the other connections.
	production: boolean;
}

interface ConfigFile {
	logs_path?: string;
	row_limit?: unknown;
	double_click_timeout?: unknown;
	connections?: unknown;
	theme?: unknown;
}

async function loadUserConfig(): Promise<ConfigFile> {
	const file: Bun.BunFile = Bun.file(USER_CONFIG_PATH);

	if (!(await file.exists())) {
		return {};
	}

	try {
		return Bun.TOML.parse(await file.text()) as ConfigFile;
	} catch (error) {
		logError(error);

		return {};
	}
}

function expandHome(path: string): string {
	if (path === "~" || path.startsWith("~/")) {
		return HOME_DIRECTORY + path.slice(1);
	}

	return path;
}

function normalizePath(path: string): string {
	return resolve(expandHome(path));
}

const userConfig: ConfigFile = await loadUserConfig();

if (userConfig.logs_path) {
	setLogsPath(normalizePath(userConfig.logs_path));
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function parsePositiveInteger(
	key: string,
	value: unknown,
	fallback: number,
): number {
	if (value === undefined) {
		return fallback;
	}

	if (isPositiveInteger(value)) {
		return value;
	}

	logError(new Error(`Invalid ${key}: ${String(value)}`));

	return fallback;
}

export const doubleClickTimeout: number = parsePositiveInteger(
	"double_click_timeout",
	userConfig.double_click_timeout,
	DEFAULT_DOUBLE_CLICK_TIMEOUT,
);

export const rowLimit: number = parsePositiveInteger(
	"row_limit",
	userConfig.row_limit,
	DEFAULT_ROW_LIMIT,
);

function optionalString(
	entry: Record<string, unknown>,
	key: string,
): string | undefined {
	const value: unknown = entry[key];

	return typeof value === "string" && value ? value : undefined;
}

// The query parameters a url can set TLS with.
const URL_SSL_PARAMS: readonly string[] = ["ssl", "sslmode"];

// A url's scheme picks the driver when the connection doesn't set one.
function urlDriver(url: string | undefined): Driver {
	return url && /^(mysql2?|mariadb):/i.test(url) ? "mysql" : "postgres";
}

// Null for a url the URL parser rejects, such as one with a socket and no
// host, which is left for the driver to read.
function parseUrl(url: string): URL | null {
	try {
		return new URL(url);
	} catch {
		return null;
	}
}

function parseConnection(
	value: unknown,
	index: number,
): ConnectionConfig | undefined {
	if (!isTable(value)) {
		logError(new Error(`Invalid connection #${index + 1}: ${String(value)}`));

		return undefined;
	}

	const name: string | undefined = optionalString(value, "name");
	const url: string | undefined = optionalString(value, "url");
	const host: string | undefined = optionalString(value, "host");
	const database: string | undefined = optionalString(value, "database");
	const parsedUrl: URL | null = url ? parseUrl(url) : null;
	const driver: unknown = value.driver ?? urlDriver(url);
	const ssl: unknown = value.ssl;
	const allowPublicKeyRetrieval: unknown = value.allow_public_key_retrieval;
	const production: unknown = value.production ?? false;

	if (!name) {
		logError(new Error(`Connection #${index + 1} has no name`));

		return undefined;
	}

	if (!(typeof driver === "string" && isOneOf(DRIVERS, driver))) {
		logError(new Error(`Invalid driver for "${name}": ${String(driver)}`));

		return undefined;
	}

	if (!url && !host) {
		logError(new Error(`Connection "${name}" needs a url or a host`));

		return undefined;
	}

	const defaults: DriverDefaults = DRIVER_DEFAULTS[driver];
	// A url the URL parser rejects can't be checked, so it counts as having no
	// database and as setting its own TLS.
	const urlHasDatabase: boolean = (parsedUrl?.pathname.length ?? 0) > 1;
	const urlSetsSsl: boolean =
		url !== undefined &&
		(parsedUrl === null ||
			URL_SSL_PARAMS.some((param: string): boolean =>
				parsedUrl.searchParams.has(param),
			));

	if (defaults.needsDatabase && !database && !urlHasDatabase) {
		logError(new Error(`Connection "${name}" needs a database`));

		return undefined;
	}

	// A url carries its own port, which an explicit port option would override.
	const port: unknown = value.port ?? (url ? undefined : defaults.port);

	if (port !== undefined && !(isPositiveInteger(port) && port <= MAX_PORT)) {
		logError(new Error(`Invalid port for "${name}": ${String(port)}`));

		return undefined;
	}

	if (
		ssl !== undefined &&
		!(typeof ssl === "string" && isOneOf(SSL_MODES, ssl))
	) {
		logError(new Error(`Invalid ssl for "${name}": ${String(ssl)}`));

		return undefined;
	}

	if (
		allowPublicKeyRetrieval !== undefined &&
		typeof allowPublicKeyRetrieval !== "boolean"
	) {
		logError(
			new Error(
				`Invalid allow_public_key_retrieval for "${name}": ${String(allowPublicKeyRetrieval)}`,
			),
		);

		return undefined;
	}

	if (typeof production !== "boolean") {
		logError(
			new Error(`Invalid production for "${name}": ${String(production)}`),
		);

		return undefined;
	}

	const connection: ConnectionConfig = {
		name: name,
		driver: driver,
		production: production,
	};
	const user: string | undefined = optionalString(value, "user");
	const password: string | undefined = optionalString(value, "password");

	if (port !== undefined) connection.port = port;
	if (url) connection.url = url;
	if (host) connection.host = host;
	if (user) connection.user = user;
	if (password) connection.password = password;
	if (database) connection.database = database;
	if (allowPublicKeyRetrieval === true) {
		connection.allowPublicKeyRetrieval = true;
	}

	if (ssl) {
		connection.ssl = ssl;
	} else if (defaults.ssl && !urlSetsSsl) {
		connection.ssl = defaults.ssl;
	}

	return connection;
}

function parseConnections(value: unknown): ConnectionConfig[] {
	if (value === undefined) {
		return [];
	}

	if (!Array.isArray(value)) {
		logError(new Error(`Invalid connections: ${String(value)}`));

		return [];
	}

	const parsed: ConnectionConfig[] = [];

	value.forEach((entry: unknown, index: number): void => {
		const connection: ConnectionConfig | undefined = parseConnection(
			entry,
			index,
		);

		if (!connection) {
			return;
		}

		// Saved state knows a connection by its name within its group, so a
		// name may be used once for production and once for the rest.
		if (
			parsed.some(
				(other: ConnectionConfig): boolean =>
					other.name === connection.name &&
					other.production === connection.production,
			)
		) {
			logError(
				new Error(
					`Duplicate ${connection.production ? "production " : ""}connection name "${connection.name}"`,
				),
			);

			return;
		}

		parsed.push(connection);
	});

	// In the order they're listed, so the selection steps through the groups
	// as shown.
	return connectionGroups(parsed).flat();
}

// The connections that aren't production, and then those that are, each in
// the config's order. Empty groups are left out.
export function connectionGroups(
	connections: readonly ConnectionConfig[],
): ConnectionConfig[][] {
	return [false, true]
		.map((production: boolean): ConnectionConfig[] =>
			connections.filter(
				(connection: ConnectionConfig): boolean =>
					connection.production === production,
			),
		)
		.filter((group: ConnectionConfig[]): boolean => group.length > 0);
}

// A connection's name, marked when it's production, for messages, since a
// production connection may share its name with another.
export function connectionLabel(connection: ConnectionConfig): string {
	return connection.production
		? `${connection.name} (production)`
		: connection.name;
}

export const connections: ConnectionConfig[] = parseConnections(
	userConfig.connections,
);

export function describeConnection(connection: ConnectionConfig): string {
	if (connection.url) {
		const url: URL | null = parseUrl(connection.url);

		if (!url) {
			// Drops the password from a url the URL parser rejects.
			return connection.url.replace(
				/^([^:/?#]+:\/\/[^:@/?#]*):[^/?#]*@/,
				"$1@",
			);
		}

		if (connection.port !== undefined) {
			url.port = String(connection.port);
		}

		return `${url.username ? `${url.username}@` : ""}${url.host}${url.pathname}`;
	}

	const user: string = connection.user ? `${connection.user}@` : "";
	const database: string = connection.database ? `/${connection.database}` : "";

	return `${user}${connection.host}:${connection.port ?? DRIVER_DEFAULTS[connection.driver].port}${database}`;
}

const COLOR_PATTERN: RegExp =
	/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

// The terminal's 16 ANSI colours, by their palette index.
const ANSI_NAMES: readonly string[] = [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"bright-black",
	"bright-red",
	"bright-green",
	"bright-yellow",
	"bright-blue",
	"bright-magenta",
	"bright-cyan",
	"bright-white",
];

// A theme colour as configured: a fixed colour, a terminal palette index, or
// the terminal's default colour. Resolved once the terminal has answered.
type ColorSpec =
	| { kind: "rgb"; rgba: RGBA }
	| { kind: "index"; index: number }
	| { kind: "default" };

// Which of the terminal's defaults "default" means: its text colour drawn as
// such (fg), its background (bg), or a plain copy of its text colour (color).
type ColorRole = "fg" | "bg" | "color";

const BLACK: RGBA = RGBA.fromValues(0, 0, 0, 1);

const WHITE: RGBA = RGBA.fromValues(1, 1, 1, 1);

const TRANSPARENT: RGBA = RGBA.fromValues(0, 0, 0, 0);

function hex(value: string): ColorSpec {
	return { kind: "rgb", rgba: parseColor(value) };
}

function ansi(index: number): ColorSpec {
	return { kind: "index", index };
}

// The default theme: the terminal's own colours.
const ANSI_THEME: Record<BaseColorKey, ColorSpec> = {
	bg: { kind: "default" },
	fg: { kind: "default" },
	border: { kind: "default" },
	success: ansi(2),
	danger: ansi(1),
	warning: ansi(3),
	accent: ansi(4),
};

// Midnight, the default before 0.3.3, which fills in a theme of hex colours.
const HEX_THEME: Record<BaseColorKey, ColorSpec> = {
	bg: hex("#0C0C0C"),
	fg: hex("#fafafa"),
	border: hex("#d4d4d4"),
	success: hex("#16a34a"),
	danger: hex("#dc2626"),
	warning: hex("#eab308"),
	accent: hex("#0369a1"),
};

const ANSI_SYNTAX: Record<SyntaxKey, ColorSpec> = {
	string: ansi(2),
	number: ansi(6),
	constant: ansi(5),
};

// GitHub's highlighting colours, for a dark and a light background.
const DARK_SYNTAX: Record<SyntaxKey, string> = {
	string: "#A5D6FF",
	number: "#79C0FF",
	constant: "#FF7B72",
};

const LIGHT_SYNTAX: Record<SyntaxKey, string> = {
	string: "#0A3069",
	number: "#0550AE",
	constant: "#CF222E",
};

// The default warning on a light background, where the yellow is hard to see.
const LIGHT_WARNING: string = "#a16207";

const PALETTE_TIMEOUT: number = 500;

function toColorSpec(value: unknown): ColorSpec | undefined {
	if (typeof value === "number") {
		return Number.isInteger(value) && value >= 0 && value <= 255
			? ansi(value)
			: undefined;
	}

	if (typeof value !== "string") {
		return undefined;
	}

	const name: string = value.toLowerCase();

	if (name === "default") {
		return { kind: "default" };
	}

	const index: number = ANSI_NAMES.indexOf(name);

	if (index !== -1) {
		return ansi(index);
	}

	if (name === "transparent" || COLOR_PATTERN.test(value)) {
		return { kind: "rgb", rgba: parseColor(value) };
	}

	return undefined;
}

function parseThemeColor(key: string, value: unknown): ColorSpec | undefined {
	if (value === undefined) {
		return undefined;
	}

	const spec: ColorSpec | undefined = toColorSpec(value);

	if (spec) {
		return spec;
	}

	logError(new Error(`Invalid color for "${key}": ${String(value)}`));

	return undefined;
}

export function withAlpha(color: RGBA, alpha: number): RGBA {
	return RGBA.fromValues(color.r, color.g, color.b, alpha);
}

// A plain RGB copy of a terminal colour, for where it's drawn as a background.
function toRgb(color: RGBA): RGBA {
	return withAlpha(color, color.a);
}

// The colour seen when top is drawn at alpha over an opaque bottom.
function blend(top: RGBA, bottom: RGBA, alpha: number): RGBA {
	const mix: (over: number, under: number) => number = (
		over: number,
		under: number,
	): number => over * alpha + under * (1 - alpha);

	return RGBA.fromValues(
		mix(top.r, bottom.r),
		mix(top.g, bottom.g),
		mix(top.b, bottom.b),
		1,
	);
}

function isLight(color: RGBA): boolean {
	return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b > 0.5;
}

export function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<K extends string>(keys: readonly K[], key: string): key is K {
	return (keys as readonly string[]).includes(key);
}

function parseColorTable<K extends string>(
	name: string,
	value: unknown,
	keys: readonly K[],
	// Keys that hold a table of their own, parsed separately.
	tables: readonly string[] = [],
): Partial<Record<K, ColorSpec>> {
	const colors: Partial<Record<K, ColorSpec>> = {};

	if (value === undefined) {
		return colors;
	}

	if (!isTable(value)) {
		logError(new Error(`Invalid ${name} table: ${String(value)}`));

		return colors;
	}

	for (const [key, color] of Object.entries(value)) {
		if (tables.includes(key)) {
			continue;
		}

		if (!isOneOf(keys, key)) {
			logError(new Error(`Unknown ${name} key "${key}"`));

			continue;
		}

		const parsed: ColorSpec | undefined = parseThemeColor(
			`${name}.${key}`,
			color,
		);

		if (parsed) {
			colors[key] = parsed;
		}
	}

	return colors;
}

const themeSpecs: Partial<Record<ThemeKey, ColorSpec>> = parseColorTable(
	"theme",
	userConfig.theme,
	THEME_KEYS,
	["syntax"],
);

const syntaxSpecs: Partial<Record<SyntaxKey, ColorSpec>> = parseColorTable(
	"theme.syntax",
	isTable(userConfig.theme) ? userConfig.theme.syntax : undefined,
	SYNTAX_KEYS,
);

// A theme with any hex colour fills the rest from Midnight, so a partial hex
// theme from before 0.3.3 looks the same.
const hexTheme: boolean = Object.values(themeSpecs).some(
	(spec: ColorSpec | undefined): boolean => spec?.kind === "rgb",
);

const defaultTheme: Record<BaseColorKey, ColorSpec> = hexTheme
	? HEX_THEME
	: ANSI_THEME;

function baseSpec(key: BaseColorKey): ColorSpec {
	return themeSpecs[key] ?? defaultTheme[key];
}

const ansiSyntax: boolean = baseSpec("bg").kind !== "rgb";

function syntaxSpec(key: SyntaxKey): ColorSpec | undefined {
	return syntaxSpecs[key] ?? (ansiSyntax ? ANSI_SYNTAX[key] : undefined);
}

const usedSpecs: ColorSpec[] = [
	...(Object.keys(defaultTheme) as BaseColorKey[]).map(baseSpec),
	...(themeSpecs.surface ? [themeSpecs.surface] : []),
	...(themeSpecs.scrollbar ? [themeSpecs.scrollbar] : []),
	...SYNTAX_KEYS.flatMap((key: SyntaxKey): ColorSpec[] => {
		const spec: ColorSpec | undefined = syntaxSpec(key);

		return spec ? [spec] : [];
	}),
];

// Only a theme with terminal colours asks the terminal for them.
const usesPalette: boolean = usedSpecs.some(
	(spec: ColorSpec): boolean => spec.kind !== "rgb",
);

const paletteSize: number = usedSpecs.some(
	(spec: ColorSpec): boolean => spec.kind === "index" && spec.index >= 16,
)
	? 256
	: 16;

function makeTheme(
	terminal: TerminalColors | null,
	mode: ThemeMode | null,
): ThemeType {
	const light: boolean = mode === "light";
	const defaultFg: RGBA = parseColor(
		terminal?.defaultForeground ?? (light ? "#000000" : "#ffffff"),
	);
	const defaultBg: RGBA = parseColor(
		terminal?.defaultBackground ?? (light ? "#ffffff" : "#000000"),
	);

	// Terminal colours keep the terminal's answer as their RGB value, which
	// blends and withAlpha use. Without one, OpenTUI uses the xterm colours.
	function resolve(spec: ColorSpec, role: ColorRole): RGBA {
		switch (spec.kind) {
			case "rgb":
				return spec.rgba;
			case "index":
				return RGBA.fromIndex(
					spec.index,
					terminal?.palette[spec.index] ?? undefined,
				);
			case "default":
				if (role === "bg") {
					return RGBA.defaultBackground(defaultBg);
				}

				return role === "fg" ? RGBA.defaultForeground(defaultFg) : defaultFg;
		}
	}

	function color(key: BaseColorKey, role: ColorRole = "color"): RGBA {
		return resolve(baseSpec(key), role);
	}

	const bg: RGBA = color("bg", "bg");
	const fg: RGBA = color("fg", "fg");
	const success: RGBA = color("success");
	const danger: RGBA = color("danger");
	const accent: RGBA = color("accent");
	const transparent: boolean = bg.a === 0;
	const dark: boolean = transparent ? isLight(fg) : !isLight(bg);
	const fallback: RGBA = dark ? BLACK : WHITE;
	const opaqueBg: RGBA = transparent ? fallback : withAlpha(bg, 1);
	const palette: Record<SyntaxKey, string> = dark ? DARK_SYNTAX : LIGHT_SYNTAX;

	function syntax(key: SyntaxKey): RGBA {
		const spec: ColorSpec | undefined = syntaxSpec(key);

		return spec ? resolve(spec, "color") : parseColor(palette[key]);
	}

	// Midnight's yellow is hard to see on a light background.
	const warning: RGBA =
		themeSpecs.warning || !hexTheme || dark
			? color("warning")
			: parseColor(LIGHT_WARNING);

	return {
		bg,
		surface: themeSpecs.surface
			? resolve(themeSpecs.surface, "bg")
			: bg.a === 1
				? bg
				: opaqueBg,
		fg,
		fg_inverse: opaqueBg,
		muted: withAlpha(fg, 0.75),
		muted_opaque: blend(fg, opaqueBg, 0.75),
		border: color("border", "fg"),
		hover: withAlpha(fg, 0.25),
		selected: withAlpha(fg, 0.75),
		selected_unfocused: withAlpha(fg, 0.4),
		active: toRgb(fg),
		pressed: withAlpha(fg, 0.75),
		input_bg: withAlpha(fg, 0.25),
		input_focused_bg: withAlpha(fg, 0.4),
		transparent: TRANSPARENT,
		scrollbar_thumb: withAlpha(fg, 0.5),
		scrollbar_track: TRANSPARENT,
		scrollbar: themeSpecs.scrollbar ? resolve(themeSpecs.scrollbar, "fg") : fg,
		accent,
		marked: withAlpha(accent, 0.25),
		marked_selected: withAlpha(accent, 0.75),
		marked_selected_unfocused: withAlpha(accent, 0.5),
		success,
		success_pressed: withAlpha(success, 0.75),
		danger,
		danger_pressed: withAlpha(danger, 0.75),
		warning,
		syntax: {
			string: syntax("string"),
			number: syntax("number"),
			constant: syntax("constant"),
		},
	};
}

// OpenTUI's own timeout doesn't cover its support probe or its wait for tmux's
// version, so the question is cut off here too.
function queryPalette(renderer: CliRenderer): Promise<TerminalColors | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout: Promise<null> = new Promise(
		(resolve: (value: null) => void): void => {
			timer = setTimeout((): void => resolve(null), PALETTE_TIMEOUT);
		},
	);

	return Promise.race([
		renderer.getPalette({ size: paletteSize, timeout: PALETTE_TIMEOUT }),
		timeout,
	])
		.catch((error: unknown): null => {
			logError(error);

			return null;
		})
		.finally((): void => {
			clearTimeout(timer);
		});
}

// Set by loadTheme before the UI is built.
export let theme: ThemeType;

export async function loadTheme(renderer: CliRenderer): Promise<void> {
	const terminal: TerminalColors | null = usesPalette
		? await queryPalette(renderer)
		: null;

	try {
		theme = makeTheme(terminal, renderer.themeMode);
	} catch (error) {
		logError(error);

		theme = makeTheme(null, renderer.themeMode);
	}
}

// The dot before a connection's name: the danger colour for production, and
// otherwise grey, or the selected row's text colour, since grey is lost on its
// background. The grey is opaque, since lists draw it straight into a buffer.
export function connectionDot(
	connection: ConnectionConfig,
	selected: boolean = false,
): Icon {
	if (connection.production) {
		return { icon: CONNECTION_DOT, color: theme.danger };
	}

	return {
		icon: CONNECTION_DOT,
		color: selected ? theme.fg_inverse : theme.muted_opaque,
	};
}
