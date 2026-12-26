import type { Command } from "commander";
import type { Core } from "../core/backlog.ts";
import {
	changeDecision,
	decisionActions,
	decisionHistory,
	decisionLine,
	decisionSummary,
	formatDecisionHistory,
	listDecisions,
	readDecision,
} from "../core/decisions.ts";
import { DECISION_STATUSES } from "../types/index.ts";
import { parsePositiveIntegerOption } from "../utils/list-window.ts";
import { resolveReadOutputMode } from "../utils/read-output-mode.ts";
import { addHelpSchema, choiceType } from "./help-schema.ts";

export function registerDecisionCommands(program: Command, task: Command, getCore: () => Promise<Core>) {
	const decisions = program.command("decision").description("review decisions stored as Markdown documents");
	const id = { name: "id", type: "Document ID", description: "Decision ID such as doc-3 or 3" };
	const json = { name: "json", type: "Boolean", description: "Print machine-readable JSON" };
	const print = (data: unknown, text: string, asJson?: boolean) =>
		console.log(asJson ? JSON.stringify(data, null, 2) : text);

	addHelpSchema(decisions.command("list"), {
		optional: [{ name: "status", type: choiceType(DECISION_STATUSES) }, { name: "search", type: "String" }, json],
		reads: "Active decisions, newest first. Filter by status and search ID, title, text, tags or source task.",
		examples: ["backlog decision list --status accepted", 'backlog decision list --search "UTC" --json'],
	})
		.description("list or search decisions")
		.option("--status <status>", DECISION_STATUSES.join(", "))
		.option("--search <text>", "case-insensitive substring")
		.option("--plain", "print text (default)")
		.option("--json", "print JSON")
		.action(async (options) => {
			const asJson = resolveReadOutputMode(options, false) === "json";
			const records = await listDecisions(await getCore(), options.status, options.search);
			print(
				{ decisions: records.map(decisionSummary) },
				records.map(decisionLine).join("\n") || "No decisions found.",
				asJson,
			);
		});

	addHelpSchema(decisions.command("create <title>"), {
		required: [{ name: "title", type: "String" }],
		optional: [{ name: "content", type: "Markdown" }, json],
		writes: "Creates a proposed decision document. Omit content to use the decision template.",
		examples: ['backlog decision create "Use UTC for exports"'],
	})
		.description("create a proposed decision")
		.option("--content <markdown>", "decision body")
		.option("--json", "print JSON")
		.action(async (title: string, options) => {
			const doc = await (await getCore()).createDocumentFromInput({
				title,
				type: "decision",
				content: options.content,
			});
			print(doc, decisionLine(doc), options.json);
		});

	addHelpSchema(decisions.command("view <id>"), {
		required: [id],
		optional: [json],
		reads: "Decision document including Markdown, status and source.",
	})
		.description("show a decision and its source")
		.option("--plain", "print text (default)")
		.option("--json", "print JSON")
		.action(async (value: string, options) => {
			const asJson = resolveReadOutputMode(options, false) === "json";
			const doc = await readDecision(await getCore(), value);
			const source = doc.sourceQuestion;
			print(
				doc,
				[decisionLine(doc), ...(source ? [`Source: ${source.taskId} Q${source.index}`] : []), "", doc.rawContent].join(
					"\n",
				),
				asJson,
			);
		});

	addHelpSchema(decisions.command("history <id>"), {
		required: [id],
		optional: [json],
		reads: "Predecessors, replacements, current accepted decision and related tasks.",
	})
		.description("trace replacements and related tasks")
		.option("--plain", "print text (default)")
		.option("--json", "print JSON")
		.action(async (value: string, options) => {
			const asJson = resolveReadOutputMode(options, false) === "json";
			const result = await decisionHistory(await getCore(), value);
			print(result, formatDecisionHistory(result), asJson);
		});

	for (const action of decisionActions) {
		const command = decisions
			.command(`${action} <id>`)
			.description(`${action} an active decision`)
			.option("--json", "print JSON");
		const required = [id];
		if (action === "supersede") {
			command.requiredOption("--by <id>", "replacement decision ID");
			required.push({ name: "by", type: "Document ID", description: "Existing replacement decision" });
		}
		addHelpSchema(command, {
			required,
			optional: [json],
			writes: "Updates the decision status and keeps its Markdown body.",
			examples: [`backlog decision ${action} doc-1${action === "supersede" ? " --by doc-2" : ""}`],
		}).action(async (value: string, options) => {
			const doc = await changeDecision(await getCore(), value, action, options.by);
			print(doc, decisionLine(doc), options.json);
		});
	}

	addHelpSchema(task.command("promote-answer <taskId> <number>"), {
		required: [
			{ name: "taskId", type: "Task ID" },
			{ name: "number", type: "Positive integer" },
		],
		optional: [{ name: "title", type: "String" }, { name: "decision", type: "Markdown" }, json],
		writes:
			"Creates one proposed decision per answered question and preserves the task. Repeating returns the existing decision.",
		examples: ['backlog task promote-answer {{TASK_ID:1}} 2 --title "Use UTC"'],
	})
		.description("turn an answered question into a proposed decision")
		.option("-t, --title <title>", "defaults to the first question line")
		.option("--decision <text>", "defaults to the answer")
		.option("--json", "print JSON")
		.action(async (taskId: string, number: string, options) => {
			const index = parsePositiveIntegerOption(number, "Question number", "backlog task promote-answer --help");
			if (index === null) return;
			const doc = await (await getCore()).promoteTaskAnswer(taskId, index, {
				title: options.title,
				decision: options.decision,
			});
			print(doc, decisionLine(doc), options.json || task.opts().json);
		});
}
