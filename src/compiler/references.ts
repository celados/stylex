import type { Node } from 'oxc-parser'

import { eachChild, type Module } from './module.ts'
import { mayHoist, scopeNames } from './scope.ts'

/**
 * The top-level names whose value the code between two offsets reads: not a local of that name, a
 * type, a property or a label.
 */
export function valuesRead(
	module: Module,
	ranges: readonly { start: number; end: number }[],
): ReadonlySet<string> {
	const hoists = mayHoist(module.code)
	const read = new Set<string>()
	const visit = (node: Node, hidden: ReadonlySet<string>): void => {
		if (!ranges.some(({ end, start }) => start < node.end && node.start < end))
			return
		if (node.type === 'Identifier') {
			if (!hidden.has(node.name)) read.add(node.name)
			return
		}
		let last: readonly string[] = []
		let inner = hidden
		eachValue(node, (child) => {
			const names =
				node.type === 'Program' ? last : scopeNames(node, child, hoists)
			if (names !== last) {
				last = names
				inner = names.length > 0 ? new Set([...hidden, ...names]) : hidden
			}
			visit(child, inner)
		})
	}
	visit(module.program, new Set())
	return read
}

/** The children that are code: without types, and without names that only label something. */
function eachValue(node: Node, visit: (child: Node) => void): void {
	switch (node.type) {
		case 'MemberExpression':
			visit(node.object)
			if (node.computed) visit(node.property)
			return
		case 'Property':
			if (node.computed) visit(node.key)
			visit(node.value)
			return
		case 'MethodDefinition':
		case 'PropertyDefinition':
			if (node.computed) visit(node.key)
			if (node.value) visit(node.value)
			return
		case 'ExportSpecifier':
			visit(node.local)
			return
		case 'ImportDeclaration':
		case 'LabeledStatement':
		case 'BreakStatement':
		case 'ContinueStatement':
			if (node.type === 'LabeledStatement') visit(node.body)
			return
		default:
			eachChild(node, (child) => {
				if (!child.type.startsWith('TS') || VALUES.has(child.type)) visit(child)
			})
	}
}

const VALUES = new Set([
	'TSAsExpression',
	'TSSatisfiesExpression',
	'TSNonNullExpression',
	'TSTypeAssertion',
	'TSInstantiationExpression',
	'TSParameterProperty',
	'TSEnumDeclaration',
	'TSEnumBody',
	'TSEnumMember',
	'TSModuleDeclaration',
	'TSModuleBlock',
	'TSExportAssignment',
])
