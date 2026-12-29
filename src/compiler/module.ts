import {
	type Expression,
	type FunctionBody,
	type ModuleExportName,
	type Node,
	parseSync,
	visitorKeys,
	type Program,
} from 'oxc-parser'

import { StylexError } from './error.ts'

export const PACKAGES = new Set(['@stylexjs/stylex', '@celados/stylex'])

export type Binding =
	| { kind: 'value'; init: Expression }
	| {
			kind: 'function'
			params: readonly Node[]
			body: FunctionBody | Expression
	  }
	| { kind: 'import'; from: string; name: string }
	| { kind: 'opaque'; why: string }

/** `name` is what the other module calls it; `*` stands for the whole module. */
export type Export =
	| { kind: 'local'; name: string }
	| { kind: 'from'; from: string; name: string }

export type Module = {
	file: string
	code: string
	program: Program
	bindings: Map<string, Binding>
	exports: Map<string, Export>
	/** `export * from …` */
	stars: string[]
	/** Local names of `import * as stylex`. */
	namespaces: Set<string>
	/** Local names of `import { create as c }` → `create`. */
	named: Map<string, string>
}

const exported = (name: ModuleExportName): string =>
	name.type === 'Literal' ? name.value : name.name

const LANGUAGE: Record<string, 'ts' | 'tsx' | 'js' | 'jsx'> = {
	ts: 'ts',
	mts: 'ts',
	cts: 'ts',
	js: 'js',
	mjs: 'js',
	cjs: 'js',
	jsx: 'jsx',
}

export function parseModule(file: string, code: string): Module {
	const extension = /\.(\w+)(?:\?.*)?$/.exec(file)?.[1] ?? 'tsx'
	const { program, errors } = parseSync(file, code, {
		lang: LANGUAGE[extension] ?? 'tsx',
		sourceType: 'module',
		rawTransfer: true,
	})
	const failed = errors.find((e) => String(e.severity) === 'Error')
	if (failed) {
		const error = new StylexError(failed.message)
		error.file = file
		error.offset = failed.labels[0]?.start
		throw error
	}
	const module: Module = {
		file,
		code,
		program,
		bindings: new Map(),
		exports: new Map(),
		stars: [],
		namespaces: new Set(),
		named: new Map(),
	}
	for (const statement of program.body) read(module, statement)
	return module
}

function read(module: Module, statement: Node): void {
	switch (statement.type) {
		case 'ImportDeclaration': {
			if (statement.importKind === 'type') return
			const from = statement.source.value
			for (const s of statement.specifiers) {
				if (s.type === 'ImportSpecifier' && s.importKind === 'type') continue
				const name =
					s.type === 'ImportSpecifier'
						? exported(s.imported)
						: s.type === 'ImportNamespaceSpecifier'
							? '*'
							: 'default'
				if (!PACKAGES.has(from))
					module.bindings.set(s.local.name, { kind: 'import', from, name })
				else if (name === '*' || name === 'default')
					module.namespaces.add(s.local.name)
				else module.named.set(s.local.name, name)
			}
			return
		}
		case 'ExportAllDeclaration': {
			if (statement.exportKind === 'type') return
			const from = statement.source.value
			if (statement.exported)
				module.exports.set(exported(statement.exported), {
					kind: 'from',
					from,
					name: '*',
				})
			else module.stars.push(from)
			return
		}
		case 'ExportDefaultDeclaration': {
			const value = statement.declaration
			if (
				value.type === 'FunctionDeclaration' ||
				value.type === 'ClassDeclaration'
			)
				return
			if (value.type === 'TSInterfaceDeclaration') return
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the declarations are excluded above
			module.bindings.set('*default*', {
				kind: 'value',
				init: value as Expression,
			})
			module.exports.set('default', { kind: 'local', name: '*default*' })
			return
		}
		case 'ExportNamedDeclaration': {
			if (statement.declaration) {
				for (const name of declare(module, statement.declaration))
					module.exports.set(name, { kind: 'local', name })
				return
			}
			for (const s of statement.specifiers)
				module.exports.set(
					exported(s.exported),
					statement.source
						? {
								kind: 'from',
								from: statement.source.value,
								name: exported(s.local),
							}
						: { kind: 'local', name: exported(s.local) },
				)
			return
		}
		default:
			declare(module, statement)
	}
}

/** Records what a top-level declaration binds and returns the names. */
function declare(module: Module, node: Node): string[] {
	if (node.type === 'VariableDeclaration')
		return node.declarations.flatMap((d) => {
			const names = [...patternNames(d.id)]
			for (const name of names) {
				let binding: Binding
				if (node.kind !== 'const')
					binding = { kind: 'opaque', why: `is declared with \`${node.kind}\`` }
				else if (d.id.type !== 'Identifier' || !d.init)
					binding = { kind: 'opaque', why: 'is destructured' }
				else binding = { kind: 'value', init: d.init }
				module.bindings.set(name, binding)
			}
			return names
		})
	if (node.type === 'FunctionDeclaration' && node.id) {
		const { name } = node.id
		module.bindings.set(
			name,
			node.body && !node.async && !node.generator
				? { kind: 'function', params: node.params, body: node.body }
				: { kind: 'opaque', why: 'is not a plain function' },
		)
		return [name]
	}
	if (
		(node.type === 'ClassDeclaration' || node.type === 'TSEnumDeclaration') &&
		node.id
	) {
		module.bindings.set(node.id.name, {
			kind: 'opaque',
			why: 'is not a value the compiler reads',
		})
		return [node.id.name]
	}
	return []
}

/** The names a binding pattern introduces. */
export function* patternNames(node: Node | null): Generator<string> {
	if (!node) return
	switch (node.type) {
		case 'Identifier':
			yield node.name
			return
		case 'ObjectPattern':
			for (const p of node.properties)
				yield* patternNames(p.type === 'RestElement' ? p.argument : p.value)
			return
		case 'ArrayPattern':
			for (const e of node.elements) yield* patternNames(e)
			return
		case 'AssignmentPattern':
			yield* patternNames(node.left)
			return
		case 'RestElement':
			yield* patternNames(node.argument)
			return
		case 'TSParameterProperty':
			yield* patternNames(node.parameter)
			return
		default: {
			const inner = unwrap(node)
			if (inner !== node) yield* patternNames(inner)
		}
	}
}

/** Strips what only TypeScript sees: `as const`, `satisfies`, `!`, parentheses. */
export function unwrap(node: Node): Node {
	let inner = node
	while (
		inner.type === 'TSAsExpression' ||
		inner.type === 'TSSatisfiesExpression' ||
		inner.type === 'TSNonNullExpression' ||
		inner.type === 'TSTypeAssertion' ||
		inner.type === 'ParenthesizedExpression'
	)
		inner = inner.expression
	return inner
}

/** The name a member expression starts from: `a.b.c` → `a`. */
export function rootName(node: Node): string | undefined {
	const inner = unwrap(node)
	if (inner.type === 'MemberExpression') return rootName(inner.object)
	return inner.type === 'Identifier' ? inner.name : undefined
}

/** `stylex.when.ancestor` → `when.ancestor`, through whichever names this module imports. */
export function apiName(module: Module, callee: Node): string | undefined {
	const node = unwrap(callee)
	if (node.type === 'Identifier') return module.named.get(node.name)
	if (
		node.type !== 'MemberExpression' ||
		node.computed ||
		node.property.type !== 'Identifier'
	)
		return undefined
	const object = unwrap(node.object)
	if (object.type === 'Identifier' && module.namespaces.has(object.name))
		return node.property.name
	const parent = apiName(module, object)
	return parent === undefined ? undefined : `${parent}.${node.property.name}`
}

/** Calls `visit` on every child node. */
export function eachChild(node: Node, visit: (child: Node) => void): void {
	for (const key of visitorKeys[node.type] ?? []) {
		const value: unknown = Reflect.get(node, key)
		if (Array.isArray(value)) {
			for (const item of value) if (isNode(item)) visit(item)
		} else if (isNode(value)) visit(value)
	}
}

function isNode(value: unknown): value is Node {
	return (
		typeof value === 'object' &&
		value !== null &&
		'type' in value &&
		'start' in value
	)
}
