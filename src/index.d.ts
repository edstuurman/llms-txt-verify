export type IssueLevel = 'error' | 'warning';

export interface VerificationIssue {
	level: IssueLevel;
	code: string;
	message: string;
	line?: number;
	url?: string;
}

export interface LlmsLink {
	label: string;
	url: string;
	section: string | null;
	line: number;
}

export interface LlmsSection {
	title: string;
	line: number;
	links: LlmsLink[];
}

export interface DuplicateUrlInfo {
	url: string;
	lines: number[];
}

export interface ParseLlmsTxtOptions {
	strictDuplicates?: boolean;
}

export interface ParseLlmsTxtResult {
	valid: boolean;
	title: string | null;
	blockquote: string | null;
	hasBlockquote: boolean;
	sections: LlmsSection[];
	links: LlmsLink[];
	duplicateUrls: DuplicateUrlInfo[];
	errors: VerificationIssue[];
	warnings: VerificationIssue[];
}

export interface TextMetrics {
	bytes: number;
	chars: number;
	lines: number;
	tokens: number;
}

export interface VerifyLlmsTxtOptions {
	distDir?: string;
	file?: string;
	url?: string;
	baseUrl?: string;
	checkLocal?: boolean;
	checkRemote?: boolean;
	strictDuplicates?: boolean;
	requireBlockquote?: boolean;
	requireFull?: boolean;
	requireJson?: boolean;
	requireRobotsRef?: boolean;
	maxTokens?: number;
	maxFullTokens?: number;
	timeoutMs?: number;
	concurrency?: number;
	fetchImpl?: typeof fetch;
}

export interface LocalLinkFailure {
	url: string;
	line: number;
	pathname: string;
	message: string;
}

export interface RemoteLinkFailure {
	url: string;
	lines: number[];
	status?: number;
	error?: string;
	message: string;
}

export interface VerifyLlmsTxtResult {
	ok: boolean;
	source: {
		type: 'dist' | 'file' | 'url';
		path?: string;
		url?: string;
		distDir?: string;
		baseUrl: string | null;
	};
	parsed: ParseLlmsTxtResult | null;
	metrics: TextMetrics & {
		fullBytes?: number;
		fullLines?: number;
		fullTokens?: number;
	};
	checks: {
		spec: { ok: boolean };
		localLinks: {
			enabled: boolean;
			checked: number;
			passed: number;
			external: number;
			failed: number;
			failures: LocalLinkFailure[];
		};
		remoteLinks: {
			enabled: boolean;
			checked: number;
			passed: number;
			skipped: number;
			failed: number;
			failures: RemoteLinkFailure[];
		};
		companions: {
			llmsFull: {
				checked: boolean;
				ok: boolean;
				tokens?: number;
				bytes?: number;
				lines?: number;
				error?: string;
			};
			llmsJson: {
				checked: boolean;
				ok: boolean;
				error?: string;
			};
			robotsTxt: {
				checked: boolean;
				ok: boolean;
				error?: string;
			};
		};
		budgets: {
			maxTokens: number | null;
			maxFullTokens: number | null;
		};
	};
	errors: VerificationIssue[];
	warnings: VerificationIssue[];
}

export interface FormatReportOptions {
	quiet?: boolean;
}

export function parseLlmsTxt(content: string, options?: ParseLlmsTxtOptions): ParseLlmsTxtResult;

export function estimateTokens(text: string): number;

export function countBytes(text: string): number;

export function countLines(text: string): number;

export function getTextMetrics(text: string): TextMetrics;

export function verifyLlmsTxt(options?: VerifyLlmsTxtOptions): Promise<VerifyLlmsTxtResult>;

export function formatReport(result: VerifyLlmsTxtResult, options?: FormatReportOptions): string;
