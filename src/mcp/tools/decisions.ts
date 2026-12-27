import {
	changeDecision,
	decisionActions,
	decisionHistory,
	decisionLine,
	formatDecisionHistory,
	listDecisions,
	readDecision,
} from "../../core/decisions.ts";
import { DECISION_STATUSES, type DecisionInput } from "../../types/index.ts";
import { BacklogToolError, runCoreOperation } from "../errors/mcp-errors.ts";
import type { McpServer } from "../server.ts";
import type { CallToolResult } from "../types.ts";
import { formatDocumentCallResult } from "../utils/document-response.ts";
import { createSimpleValidatedTool } from "../validation/tool-wrapper.ts";
import type { JsonSchema } from "../validation/validators.ts";

export function registerDecisionTools(server: McpServer) {
	const id: JsonSchema = { type: "string", minLength: 1, maxLength: 100 };
	const title: JsonSchema = { type: "string", minLength: 1 };
	const text = (value: string): CallToolResult => ({ content: [{ type: "text", text: value }] });
	function add<T extends Record<string, unknown>>(
		name: string,
		description: string,
		properties: Record<string, JsonSchema>,
		required: string[],
		readOnlyHint: boolean,
		run: (args: T) => Promise<CallToolResult>,
	) {
		const inputSchema: JsonSchema = { type: "object", properties, required, additionalProperties: false };
		server.addTool(
			createSimpleValidatedTool<T>(
				{ name, description, inputSchema, annotations: { readOnlyHint, destructiveHint: name === "decision_delete" } },
				inputSchema,
				async (args) => {
					try {
						return await runCoreOperation(() => run(args));
					} catch (error) {
						if (error instanceof BacklogToolError) throw error;
						throw new BacklogToolError(error instanceof Error ? error.message : String(error), "OPERATION_FAILED");
					}
				},
			),
		);
	}
	add(
		"decision_list",
		"List active decisions, or archived decisions with archived=true. Filter by status or search ID, title, body, tags and source task.",
		{
			status: { type: "string", enum: [...DECISION_STATUSES] },
			search: { type: "string" },
			archived: { type: "boolean" },
		},
		[],
		true,
		async ({ status, search, archived }: { status?: string; search?: string; archived?: boolean }) =>
			text(
				(await listDecisions(server, status, search, archived)).map(decisionLine).join("\n") || "No decisions found.",
			),
	);
	add(
		"decision_view",
		"Read one decision and its source question.",
		{ id },
		["id"],
		true,
		async ({ id }: { id: string }) => formatDocumentCallResult(await readDecision(server, id)),
	);
	const sections: Record<string, JsonSchema> = { status: { type: "string", enum: [...DECISION_STATUSES] } };
	for (const key of ["context", "decision", "consequences", "alternatives"])
		sections[key] = { type: "string", preserveWhitespace: true };
	add(
		"decision_edit",
		"Update independent decision sections, status or replacement.",
		{ id, title, ...sections, supersededBy: { type: "string" }, expectedRevision: id },
		["id"],
		false,
		async (args: DecisionInput & { id: string }) => formatDocumentCallResult(await server.editDecision(args.id, args)),
	);
	for (const op of ["archive", "restore", "delete"] as const) {
		add(
			`decision_${op}`,
			`${op} an independent decision.`,
			{ id, expectedRevision: id },
			["id"],
			false,
			async ({ id, expectedRevision }: { id: string; expectedRevision?: string }) =>
				op === "delete"
					? text(JSON.stringify(await server.deleteDecision(id, expectedRevision)))
					: formatDocumentCallResult(await server.moveDecision(id, op === "archive", expectedRevision)),
		);
	}
	add(
		"decision_create",
		"Create a proposed decision. Omit content to use the decision template.",
		{ ...sections, title, content: { type: "string", preserveWhitespace: true } },
		["title"],
		false,
		async (input: DecisionInput) => formatDocumentCallResult(await server.createDecisionFromInput(input)),
	);
	add(
		"decision_history",
		"Trace earlier decisions, replacements, the current accepted decision and related tasks.",
		{ id },
		["id"],
		true,
		async ({ id }: { id: string }) => text(formatDecisionHistory(await decisionHistory(server, id))),
	);
	for (const action of decisionActions) {
		const replacement = action === "supersede";
		add(
			`decision_${action}`,
			replacement
				? "Mark id superseded by another decision (by)."
				: `${action === "accept" ? "Accept" : "Reject"} a decision.`,
			replacement ? { id, by: id } : { id },
			replacement ? ["id", "by"] : ["id"],
			false,
			async ({ id, by }: { id: string; by?: string }) =>
				formatDocumentCallResult(await changeDecision(server, id, action, by)),
		);
	}
	add(
		"task_promote_answer",
		"Create a proposed decision from an answered task question. Repeats return the linked decision.",
		{
			id,
			number: { type: "integer", minimum: 1 },
			title,
			decision: { type: "string", minLength: 1, preserveWhitespace: true },
		},
		["id", "number"],
		false,
		async ({ id, number, title, decision }: { id: string; number: number; title?: string; decision?: string }) =>
			formatDocumentCallResult(await server.promoteTaskAnswer(id, number, { title, decision })),
	);
}
