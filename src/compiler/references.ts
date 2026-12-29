import type { Node } from 'oxc-parser'

import { eachChild, type Module, patternNames } from './module.ts'
import { mayHoist, scopeNames } from './scope.ts'

/** Names in scope → one id per declaration; the module's own names are their own id. */
type Scope = ReadonlyMap<string, string>

export type References = {
	/** Every place a declaration's value is read or its name written, by the declaration's id. */
	of: (id: string) => readonly Node[]
	/** The id of the declaration an identifier names or, in a pattern, declares. */
	id: (identifier: Node) => string | undefined
	parent: (node: Node) => Node | undefined
}

const known = new WeakMap<Module, References>()

/** Where the module names what: types, property names and labels are not references. */
export function references(module: Module): References {
	let found = known.get(module)
	if (!found) known.set(module, (found = collect(module)))
	return found
}

function collect(module: Module): References {
	const hoists = mayHoist(module.code)
	const reads = new Map<string, Node[]>()
	const ids = new Map<Node, string>()
	const parents = new Map<Node, Node>()
	let count = 0

	const visit = (node: Node, outer: Scope): void => {
		if (node.type === 'Identifier') {
			const id = outer.get(node.name) ?? node.name
			ids.set(node, id)
			const own = reads.get(id)
			if (own) own.push(node)
			else reads.set(id, [node])
			return
		}
		let scope = outer
		const own = node.type === 'Program' ? [] : scopeNames(node, hoists)
		if (own.length > 0) {
			const inner = new Map(outer)
			for (const name of own) inner.set(name, `${name} ${++count}`)
			// A declared function's name belongs to its surroundings, unless a parameter takes it.
			if (
				node.type === 'FunctionDeclaration' &&
				node.id &&
				!node.params.some((p) =>
					[...patternNames(p)].includes(node.id?.name ?? ''),
				)
			)
				inner.set(node.id.name, outer.get(node.id.name) ?? node.id.name)
			scope = inner
		}
		eachValue(node, (child) => {
			parents.set(child, node)
			visit(child, scope)
		})
	}
	visit(module.program, new Map())
	return {
		of: (id) => reads.get(id) ?? [],
		id: (node) => ids.get(node),
		parent: (node) => parents.get(node),
	}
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
