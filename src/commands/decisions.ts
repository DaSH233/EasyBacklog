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
import { stripDecisionSectionMarkers } from "../markdown/structured-sections.ts";
import { DECISION_STATUSES } from "../types/index.ts";
import { parsePositiveIntegerOption } from "../utils/list-window.ts";
import { resolveReadOutputMode } from "../utils/read-output-mode.ts";
import { addHelpSchema, choiceType } from "./help-schema.ts";

export function registerDecisionCommands(program: Command, task: Command, getCore: () => Promise<Core>) {
	const decisions = program
		.command("decision")
		.description("manage independent Markdown decisions and migrate legacy decision documents");
	const id = { name: "id", type: "Decision ID", description: "decision-3, 3 or legacy doc-3" };
	const json = { name: "json", type: "Boolean", description: "Print machine-readable JSON" };
	const print = (data: unknown, text: string, asJson?: boolean) =>
		console.log(asJson ? JSON.stringify(data, null, 2) : text);

	addHelpSchema(decisions.command("list"), {
		optional: [{ name: "status", type: choiceType(DECISION_STATUSES) }, { name: "search", type: "String" }, json],
		reads: "Active decisions, newest first. Filter by status and search ID, title, text, tags or source task.",
		examples: ["backlog decision list --status accepted", 'backlog decision list --search "UTC" --json'],
	})
		.description("list or search decisions")
		.option("--archived", "list archived decisions")
		.option("--status <status>", DECISION_STATUSES.join(", "))
		.option("--search <text>", "case-insensitive substring")
		.option("--plain", "print text (default)")
		.option("--json", "print JSON")
		.action(async (options) => {
			const asJson = resolveReadOutputMode(options, false) === "json";
			const records = await listDecisions(await getCore(), options.status, options.search, options.archived);
			print(
				{ decisions: records.map(decisionSummary) },
				records.map(decisionLine).join("\n") || "No decisions found.",
				asJson,
			);
		});

	const fields = (command: Command) =>
		command
			.option("-s, --status <status>", DECISION_STATUSES.join(", "))
			.option("--context <text>", "context")
			.option("--decision <text>", "decision")
			.option("--consequences <text>", "consequences")
			.option("--alternatives <text>", "alternatives")
			.option("--json", "print JSON");
	fields(
		decisions
			.command("create <title>")
			.description("create an independent decision")
			.option("--content <markdown>", "initial Markdown"),
	).action(async (title: string, options) => {
		const row = await (await getCore()).createDecisionFromInput({ ...options, title });
		print(row, decisionLine(row), options.json);
	});
	fields(
		decisions
			.command("edit <id>")
			.description("edit metadata or individual sections")
			.option("-t, --title <title>")
			.option("--superseded-by <id>", "replacement ID, empty to clear")
			.option("--expected-revision <revision>"),
	).action(async (id: string, options) => {
		const row = await (await getCore()).editDecision(id, options);
		print(row, decisionLine(row), options.json);
	});
	decisions
		.command("search <query>")
		.option("--limit <number>")
		.option("--plain")
		.option("--json")
		.action(async (query: string, options) => {
			const limit = options.limit
				? parsePositiveIntegerOption(options.limit, "Limit", "backlog decision search --help")
				: undefined;
			const rows = (await listDecisions(await getCore(), undefined, query)).slice(0, limit ?? undefined);
			print(
				{ decisions: rows.map(decisionSummary) },
				rows.map(decisionLine).join("\n") || "No decisions found.",
				options.json,
			);
		});
	for (const operation of ["archive", "restore", "delete"] as const) {
		decisions
			.command(`${operation} <id>`)
			.description(
				operation === "delete"
					? "permanently delete an archived decision and remove structured links"
					: `${operation} an independent decision`,
			)
			.option("--json")
			.action(async (id: string, options) => {
				const core = await getCore();
				if (operation === "delete") {
					const result = await core.deleteDecision(id);
					print(
						result,
						`Deleted ${result.id}\nUpdated: ${[...result.tasks, ...result.decisions].join(", ")}`,
						options.json,
					);
				} else {
					const row = await core.moveDecision(id, operation === "archive");
					print(row, decisionLine(row), options.json);
				}
			});
	}
	decisions
		.command("migrate")
		.description("preview converting legacy decision documents and task links")
		.option("--preview", "preview only (default)")
		.option("--expected-impact <revision>", "apply the reviewed migration")
		.option("--json")
		.action(async (options) => {
			if (options.preview && options.expectedImpact !== undefined)
				throw new Error("Choose either --preview or --expected-impact.");
			const plan = await (await getCore()).migrateDecisions(options.expectedImpact);
			print(
				plan,
				[
					...plan.mapping.map((m) => `${m.from} → ${m.to} ${m.title}`),
					`Tasks: ${plan.tasks.join(", ")}`,
					options.expectedImpact ? "Migration applied." : `Preview: ${plan.revision}`,
				].join("\n"),
				options.json,
			);
		});

	addHelpSchema(decisions.command("view <id>"), {
		required: [id],
		optional: [json],
		reads: "Decision including Markdown, status and source.",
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
				[
					decisionLine(doc),
					...(source ? [`Source: ${source.taskId} Q${source.index}`] : []),
					"",
					stripDecisionSectionMarkers(doc.rawContent),
				].join("\n"),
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
			command
				.argument("[title]", "create a replacement (accepted by default)")
				.option("--context <text>")
				.option("--consequences <text>")
				.option("--alternatives <text>")
				.option("--status <status>", DECISION_STATUSES.join(", "))
				.option("--decision <text>")
				.option("--with <id>", "replacement decision ID")
				.option("--by <id>", "alias for --with");
		}
		addHelpSchema(command, {
			required,
			optional: [json],
			writes: "Updates the decision status and keeps its Markdown body.",
			examples: [`backlog decision ${action} decision-1${action === "supersede" ? " --with decision-2" : ""}`],
		}).action(async (value: string, arg, flags) => {
			const core = await getCore();
			const options = action === "supersede" ? flags : arg;
			const by = options.by ?? options.with;
			if (action === "supersede") {
				if ([arg, options.by, options.with].filter(Boolean).length !== 1)
					throw new Error("Choose a replacement title or --with <id>.");
				if (arg) {
					const result = await core.supersedeWithNewDecision(value, { ...options, title: arg });
					print(result, `${decisionLine(result.superseded)}\n${decisionLine(result.successor)}`, options.json);
					return;
				}
			}
			const doc = await changeDecision(core, value, action, by);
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
