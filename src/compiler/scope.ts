import type { Node } from 'oxc-parser'

import { eachChild, patternNames } from './module.ts'

export const isFunction = (node: Node): boolean =>
	node.type === 'ArrowFunctionExpression' ||
	node.type === 'FunctionExpression' ||
	node.type === 'FunctionDeclaration'

/** Whether a module may hold a `var`: finding what one hoists takes a walk of every function. */
export const mayHoist = (code: string): boolean => /\bvar\b(?!\()/.test(code)

/** Names a node declares for one of its children. */
export function scopeNames(
	node: Node,
	child: Node,
	hoists: boolean,
): readonly string[] {
	const isBody = isFunction(node) && 'body' in node && child === node.body
	// A default parameter does not see what the body declares, nor a `switch`'s value its cases.
	if (node.type === 'SwitchStatement' && child === node.discriminant) return []
	const known = isBody ? bodies : around
	let names = known.get(node)
	if (!names) {
		names = isBody
			? [...scopeOf(node, hoists), ...hoisted(child, hoists)]
			: scopeOf(node, hoists)
		known.set(node, names)
	}
	return names
}

const around = new WeakMap<Node, readonly string[]>()
const bodies = new WeakMap<Node, readonly string[]>()

function scopeOf(node: Node, hoists: boolean): string[] {
	switch (node.type) {
		case 'ArrowFunctionExpression':
		case 'FunctionExpression':
		case 'FunctionDeclaration':
			return [
				...node.params.flatMap((p) => [...patternNames(p)]),
				...(node.type !== 'ArrowFunctionExpression' && node.id
					? [node.id.name]
					: []),
			]
		case 'StaticBlock':
			return hoisted(node, hoists)
		case 'BlockStatement':
		case 'TSModuleBlock':
			return node.body.flatMap(declared)
		case 'SwitchStatement':
			return node.cases.flatMap((c) => c.consequent.flatMap(declared))
		case 'ForStatement':
			return node.init ? declared(node.init) : []
		case 'ForInStatement':
		case 'ForOfStatement':
			return declared(node.left)
		case 'CatchClause':
			return [...patternNames(node.param)]
		case 'ClassExpression':
			return node.id ? [node.id.name] : []
		default:
			return []
	}
}

function declared(statement: Node): string[] {
	const node =
		statement.type === 'ExportNamedDeclaration' && statement.declaration
			? statement.declaration
			: statement
	if (node.type === 'VariableDeclaration')
		return node.declarations.flatMap((d) => [...patternNames(d.id)])
	if (
		(node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') &&
		node.id
	)
		return [node.id.name]
	return []
}

/** What a function body declares, with `var` from any block inside it. */
function hoisted(body: Node, vars: boolean): string[] {
	if (body.type !== 'BlockStatement' && body.type !== 'StaticBlock') return []
	const out = body.body.flatMap(declared)
	const visit = (node: Node): void => {
		if (node.type === 'VariableDeclaration' && node.kind === 'var')
			out.push(...declared(node))
		if (!isFunction(node)) eachChild(node, visit)
	}
	if (vars) visit(body)
	return out
}
