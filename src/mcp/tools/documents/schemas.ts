import { DECISION_STATUSES, DOCUMENT_TYPE_VALUES } from "../../../types/index.ts";
import type { JsonSchema } from "../../validation/validators.ts";

const DOCUMENT_TYPE_ENUM = [...DOCUMENT_TYPE_VALUES];
const decisionStatus = { type: "string", enum: [...DECISION_STATUSES] };

export const documentListSchema: JsonSchema = {
	type: "object",
	properties: {
		search: {
			type: "string",
			maxLength: 200,
		},
	},
	required: [],
	additionalProperties: false,
};

export const documentViewSchema: JsonSchema = {
	type: "object",
	properties: {
		id: {
			type: "string",
			minLength: 1,
			maxLength: 100,
		},
	},
	required: ["id"],
	additionalProperties: false,
};

/**
 * Archive, restore and delete take the same input as view: the ID of one document. Unknown fields
 * are rejected, so there is no confirmation field.
 */
export const documentArchiveSchema: JsonSchema = documentViewSchema;
export const documentRestoreSchema: JsonSchema = documentViewSchema;
export const documentDeleteSchema: JsonSchema = documentViewSchema;

export const documentCreateSchema: JsonSchema = {
	type: "object",
	properties: {
		decisionStatus,
		supersededBy: {
			type: "string",
			maxLength: 100,
			description: "Replacement decision document ID. Use empty text to clear the link.",
		},
		title: {
			type: "string",
			minLength: 1,
			maxLength: 200,
		},
		content: {
			type: "string",
		},
		type: {
			type: "string",
			maxLength: 50,
			enum: DOCUMENT_TYPE_ENUM,
		},
		path: {
			type: "string",
			maxLength: 300,
		},
		tags: {
			type: "array",
			items: { type: "string", maxLength: 100 },
			maxItems: 50,
		},
	},
	required: ["title"],
	additionalProperties: false,
};

export const documentUpdateSchema: JsonSchema = {
	type: "object",
	properties: {
		decisionStatus,
		supersededBy: {
			type: "string",
			maxLength: 100,
			description: "Replacement decision document ID. Use empty text to clear the link.",
		},
		id: {
			type: "string",
			minLength: 1,
			maxLength: 100,
		},
		title: {
			type: "string",
			minLength: 1,
			maxLength: 200,
		},
		clearContent: { type: "boolean", description: "Clear the body. Cannot combine with content." },
		content: {
			type: "string",
		},
		type: {
			type: "string",
			maxLength: 50,
			enum: DOCUMENT_TYPE_ENUM,
		},
		path: {
			type: "string",
			maxLength: 300,
		},
		tags: {
			type: "array",
			items: { type: "string", maxLength: 100 },
			maxItems: 50,
		},
	},
	required: ["id"],
	additionalProperties: false,
};

export const documentSearchSchema: JsonSchema = {
	type: "object",
	properties: {
		query: {
			type: "string",
			minLength: 1,
			maxLength: 200,
		},
		limit: {
			type: "number",
			minimum: 1,
			maximum: 100,
		},
	},
	required: ["query"],
	additionalProperties: false,
};
