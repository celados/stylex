import type { Node } from 'oxc-parser'

import MagicString, { type SourceMap } from 'magic-string'

import type { Choice } from '../results.ts'
import type { Rule } from './rule.ts'

import { merge } from '../merge.ts'
import { locate, MissingStyle, StylexError } from './error.ts'
import {
	type DynamicStyle,
	type Evaluated,
	type Constant,
	Evaluator,
	isDeclared,
	isPlain,
	Marker,
	mentions,
	type Program,
	refuseForeign,
	Styles,
	Theme,
	Unresolved,
} from './evaluate.ts'
import { Typed, VarGroup } from './globals.ts'
import { apiName, eachChild, type Module, rootName, unwrap } from './module.ts'
import { valuesRead } from './references.ts'
import { isFunction, mayHoist, scopeNames } from './scope.ts'
import { Fallbacks, type Style } from './style.ts'

export type Transformed = {
	code: string
	map: SourceMap
	/** Everything the module's styles need, its own rules and those of what it refers to. */
	rules: Rule[]
	/** What each style the module defines gives each property. */
	choices: Choice[]
	/** Files whose content went into the result, besides the module itself. */
	files: string[]
}

type Call = Extract<Node, { type: 'CallExpression' }>
type Names = ReadonlySet<string>
type Site = {
	call: Call
	api: string
	/** The top-level constant it initialises. */
	name: string | undefined
	/** Local names that hide the module's own, per function or block around the call. */
	hidden: Names
	spread: Extract<Node, { type: 'JSXSpreadAttribute' }> | undefined
	element: Extract<Node, { type: 'JSXOpeningElement' }> | undefined
}

const RUNTIME = new Set(['props'])
// Read inside another call; on its own it is only an argument that call has not seen.
const ARGUMENT = /^(?:when\.|types\.|firstThatWorks$)/
const DYNAMIC = '__stylexDynamic'
const FREEZE = '__stylexFreeze'

export function transformModule(
	program: Program,
	module: Module,
): Transformed | null {
	if (module.namespaces.size === 0 && module.named.size === 0) return null
	const evaluator = new Evaluator(program)
	const code = new MagicString(module.code)
	const rules = new Map<string, Rule>()
	const files = new Set<string>()
	const choices: Choice[] = []
	const frozen = new Map<string, Constant>()
	const take = (found: Evaluated): unknown => {
		refuseForeign(module, found)
		for (const [id, constant] of found.frozen) frozen.set(id, constant)
		for (const [key, rule] of found.rules) rules.set(key, rule)
		for (const file of found.files) files.add(file)
		return found.value
	}
	const helpers = new Set<string>()
	const helper = (name: string): string => {
		helpers.add(name)
		return freeName(module.code, name)
	}
	const compiled: Site[] = []
	for (const site of sites(module)) {
		const { api, call, name } = site
		if (RUNTIME.has(api)) {
			refuseMissing(evaluator, module, site)
			const found = fold(evaluator, module, site)
			if (!found) continue
			take(found)
			write(code, site, String(found.value))
			compiled.push(site)
			continue
		}
		locate(module.file, call, () => {
			// In a helper that definitions call when compiling. Run in the browser, it throws.
			if (site.hidden.size > 0 && ARGUMENT.test(api)) return
			if (site.hidden.size > 0 && api !== 'defaultMarker')
				throw new StylexError(
					`stylex.${api}() must be at the top level of the module: styles are fixed when compiling.`,
				)
			const value = take(
				name
					? evaluator.binding(module, name)
					: evaluator.collect(module, () =>
							evaluator.expression(call, { module, locals: undefined }),
						),
			)
			if (value instanceof Styles) choices.push(...choicesOf(value))
			code.overwrite(call.start, call.end, literal(module, value, helper))
			compiled.push(site)
		})
	}
	keepImports(module, compiled, code)
	for (const { name } of frozen.values()) {
		const binding = module.bindings.get(name)
		if (binding?.kind !== 'value') continue
		const { end, start } = binding.init
		// What a call returns, something else may hold: the freeze then stays though the name goes.
		const pure = calls(module, binding.init) ? '' : '/* @__PURE__ */ '
		code.appendLeft(start, `${pure}${helper(FREEZE)}(`)
		code.appendRight(end, ')')
	}
	// On the first line, so nothing below it moves.
	if (helpers.size > 0) {
		const names = [...helpers].map((name) => {
			const own = helper(name)
			return own === name ? name : `${name} as ${own}`
		})
		code.prepend(`import { ${names.join(', ')} } from "@stylexjs/stylex";`)
	}
	files.delete(module.file)
	return {
		code: code.toString(),
		map: code.generateMap({
			hires: 'boundary',
			source: module.file,
			includeContent: true,
		}),
		rules: [...rules.values()],
		choices,
		files: [...files],
	}
}

function* choicesOf(styles: Styles): Generator<Choice> {
	for (const entry of styles.entries.values())
		for (const [property, atoms] of 'style' in entry ? entry.style : entry)
			if (atoms.length > 0)
				yield [property, atoms.map(({ className }) => className)]
}

/** Whether evaluating the node runs a function of the program's. */
function calls(module: Module, node: Node): boolean {
	if (isFunction(node)) return false
	if (node.type === 'CallExpression' && apiName(module, node.callee))
		return false
	if (/^(?:Call|New|TaggedTemplate)Expression$/.test(node.type)) return true
	let found = false
	eachChild(node, (child) => {
		found ||= calls(module, child)
	})
	return found
}

const freeName = (code: string, name: string): string =>
	code.includes(name) ? freeName(code, `${name}_`) : name

/**
 * An import whose last use was compiled away looks unused, and TypeScript drops it with all it
 * does: the variables the other module declares, whatever else it runs.
 */
function keepImports(
	module: Module,
	compiled: readonly Site[],
	code: MagicString,
): void {
	if (compiled.length === 0) return
	const used = valuesRead(
		module,
		compiled.map(({ call }) => call),
	)
	for (const statement of module.program.body)
		if (
			statement.type === 'ImportDeclaration' &&
			statement.specifiers.some(({ local }) => {
				const binding = module.bindings.get(local.name)
				return binding?.kind === 'import' && used.has(local.name)
			})
		)
			code.appendLeft(
				statement.end,
				`;import ${JSON.stringify(statement.source.value)};`,
			)
}

function write(code: MagicString, site: Site, className: string): void {
	const { call, element, spread } = site
	const alone = element?.attributes.every(
		(a) =>
			a.type === 'JSXSpreadAttribute' ||
			a.name.type !== 'JSXIdentifier' ||
			!['class', 'className', 'classList'].includes(a.name.name),
	)
	// A plain attribute goes into the element's template; a spread is applied at run time.
	if (spread && alone && className)
		code.overwrite(spread.start, spread.end, `class="${className}"`)
	else
		code.overwrite(
			call.start,
			call.end,
			className ? `({ class: "${className}" })` : '({})',
		)
}

const sitesOf = new WeakMap<Module, readonly Site[]>()

/** Every StyleX call outside another one, in source order. */
function sites(module: Module): readonly Site[] {
	let found = sitesOf.get(module)
	if (!found) sitesOf.set(module, (found = findSites(module)))
	return found
}

function findSites(module: Module): Site[] {
	const hoists = mayHoist(module.code)
	const names = [
		...[...module.namespaces].map((n) => `${escape(n)}\\s*\\.`),
		...[...module.named.keys()].map((n) => `${escape(n)}\\b`),
	]
	const positions = [
		...module.code.matchAll(
			new RegExp(`(?<![\\w$])(?:${names.join('|')})`, 'g'),
		),
	].map((m) => m.index)
	// Subtrees without an occurrence are skipped, which is most of a program.
	const relevant = (node: Node): boolean => {
		let low = 0
		let high = positions.length
		while (low < high) {
			const middle = (low + high) >> 1
			if ((positions[middle] ?? 0) < node.start) low = middle + 1
			else high = middle
		}
		return low < positions.length && (positions[low] ?? 0) < node.end
	}
	const top = new Map<Node, string>()
	for (const [name, binding] of module.bindings)
		if (binding.kind === 'value') top.set(unwrap(binding.init), name)

	const out: Site[] = []
	type Around = Pick<Site, 'hidden' | 'spread' | 'element'>
	const visit = (node: Node, around: Around): void => {
		if (!relevant(node) || node.type === 'ImportDeclaration') return
		let inner = (_: Node): Around => around
		if (node.type === 'CallExpression') {
			const api = apiName(module, node.callee)
			const root = rootName(node.callee)
			if (api && !(root && around.hidden.has(root))) {
				const name = around.hidden.size === 0 ? top.get(node) : undefined
				out.push({ call: node, api, name, ...around })
				if (!RUNTIME.has(api)) return
			}
			inner = () => ({ ...around, spread: undefined })
		} else if (node.type === 'JSXOpeningElement')
			inner = () => ({ ...around, element: node })
		else if (node.type === 'JSXSpreadAttribute')
			inner = () => ({
				...around,
				spread:
					unwrap(node.argument).type === 'CallExpression' ? node : undefined,
			})
		else {
			const inside = isFunction(node) || NESTED.test(node.type)
			inner = (child) => {
				const own = scopeNames(node, child, hoists)
				return own.length > 0 || inside
					? {
							hidden: new Set([
								...around.hidden,
								...own,
								...(inside ? [INSIDE] : []),
							]),
							spread: undefined,
							element: undefined,
						}
					: around
			}
		}
		eachChild(node, (child) => {
			if (relevant(child)) visit(child, inner(child))
		})
	}
	for (const statement of module.program.body)
		visit(statement, {
			hidden: new Set(),
			spread: undefined,
			element: undefined,
		})
	return out
}

/** Marks code that is not at the top level of the module; no declared name can equal it. */
const INSIDE = '=>'
const NESTED =
	/^(?:BlockStatement|CatchClause|ClassBody|DoWhileStatement|For\w*Statement|IfStatement|LabeledStatement|SwitchStatement|TSModuleBlock|TryStatement|WhileStatement)$/

const escape = (name: string): string => name.replace(/\$/g, '\\$')

/**
 * The class a `stylex.props()` call always gives, when every argument is a style fixed at build
 * time. Any other call stays as written and merges at run time.
 */
function fold(
	evaluator: Evaluator,
	module: Module,
	site: Site,
): Evaluated | undefined {
	const styles = site.call.arguments.map((argument) => {
		const node = unwrap(argument)
		return node.type === 'MemberExpression' || node.type === 'Identifier'
			? node
			: undefined
	})
	const present = styles.filter((node) => node !== undefined)
	if (present.length !== styles.length) return undefined
	for (const node of present) {
		const root = rootName(node)
		if (!root || site.hidden.has(root) || !module.bindings.has(root))
			return undefined
		if (!isFixed(module, node)) return undefined
	}
	let dynamic = false
	const found = attempt(() => {
		const folded = evaluator.collect(module, () => {
			const values: Record<string, string | null | true>[] = []
			for (const node of present) {
				const value = evaluator.expression(node, { module, locals: undefined })
				if (value instanceof Marker)
					values.push({ $$css: true, [value.className]: value.className })
				else if (value instanceof Theme)
					values.push({
						$$css: true,
						[value.group]: `${value.className} ${value.group}`,
					})
				else if (value instanceof Map) {
					const style: Record<string, string | null | true> = { $$css: true }
					for (const [key, atoms] of value) {
						if (typeof key !== 'string' || !Array.isArray(atoms)) dynamic = true
						else style[key] = atoms.map(className).join(' ') || null
					}
					values.push(style)
				} else dynamic = true
			}
			return merge(values).class ?? ''
		})
		refuseForeign(module, folded)
		return folded
	})
	return dynamic ? undefined : found
}

/** A style named in `props()` that its styles do not have: at run time it would just be absent. */
function refuseMissing(evaluator: Evaluator, module: Module, site: Site): void {
	const read = (node: Node) =>
		attempt(() =>
			evaluator.collect(module, () =>
				evaluator.expression(node, { module, locals: undefined }),
			),
		)
	const visit = (node: Node): void => {
		if (isFunction(node)) return
		if (node.type === 'Identifier') {
			// `const last = styles.last`: the mistake is there, and shows here.
			const binding = site.hidden.has(node.name)
				? undefined
				: module.bindings.get(node.name)
			if (
				binding?.kind === 'value' &&
				unwrap(binding.init).type === 'MemberExpression'
			)
				read(node)
			return
		}
		if (node.type === 'MemberExpression') {
			const root = rootName(node.object)
			const isKnown =
				isFixed(module, node.object) &&
				root !== undefined &&
				!site.hidden.has(root) &&
				module.bindings.has(root) &&
				!(node.computed && mentions(node.property, site.hidden))
			// A key only the running program knows is left to it.
			if (isKnown && read(node.object)?.value instanceof Styles) read(node)
		}
		eachChild(node, (child) => {
			if (
				node.type !== 'MemberExpression' ||
				child !== node.property ||
				node.computed
			)
				visit(child)
		})
	}
	for (const argument of site.call.arguments) visit(argument)
}

/** `styles.root`, not `styles[size]`: a computed key may be known, but reads as a run-time choice. */
function isFixed(module: Module, node: Node): boolean {
	const inner = unwrap(node)
	if (inner.type === 'Identifier') return true
	return (
		inner.type === 'MemberExpression' &&
		(!inner.computed || unwrap(inner.property).type === 'Literal') &&
		isFixed(module, inner.object)
	)
}

/** A style that cannot be read here is left to the runtime, which merges it the same way. */
function attempt<T>(run: () => T): T | undefined {
	try {
		return run()
	} catch (error) {
		if (error instanceof Unresolved || error instanceof MissingStyle)
			throw error
		if (error instanceof StylexError) return undefined
		throw error
	}
}

function className(atom: unknown): string {
	return isPlain(atom) && typeof atom['className'] === 'string'
		? atom['className']
		: ''
}

type Helper = (name: string) => string

function literal(module: Module, value: unknown, helper: Helper): string {
	if (value instanceof Marker)
		return object([[value.className, JSON.stringify(value.className)], FLAG])
	if (value instanceof Theme)
		return object([
			[value.group, JSON.stringify(`${value.className} ${value.group}`)],
			FLAG,
		])
	if (value instanceof VarGroup)
		return object([
			...[...value.vars].map(
				([key, name]) => [key, JSON.stringify(`var(${name})`)] as const,
			),
			['__varGroupHash__', JSON.stringify(value.className)],
		])
	if (value instanceof Styles)
		return object(
			[...value.entries].map(([key, entry]) => [
				key,
				'fn' in entry
					? dynamicFunction(module, entry, helper)
					: styleObject(entry),
			]),
		)
	if (value instanceof Fallbacks || value instanceof Typed) return 'void 0'
	return isDeclared(value)
		? `/* @__PURE__ */ ${helper(FREEZE)}(${data(value)})`
		: data(value)
}

/** A constant as source text. `JSON.stringify` would drop or change what it does not know. */
function data(value: unknown): string {
	if (typeof value === 'string') return JSON.stringify(value)
	// As operators: a module can have a name `undefined`, `NaN` or `Infinity` of its own.
	if (value === undefined) return 'void 0'
	if (typeof value === 'number') {
		if (Number.isNaN(value)) return '(0 / 0)'
		if (!Number.isFinite(value)) return value > 0 ? '(1 / 0)' : '(-1 / 0)'
		return Object.is(value, -0) ? '-0' : `${value}`
	}
	if (value === null || typeof value === 'boolean') return `${value}`
	if (Array.isArray(value)) return `[${value.map(data).join(', ')}]`
	if (isPlain(value))
		return `({ ${Object.entries(value)
			.map(([key, inner]) => `${JSON.stringify(key)}: ${data(inner)}`)
			.join(', ')} })`
	throw new StylexError('This constant holds what has no run-time value.')
}

const FLAG = ['$$css', 'true'] as const

function object(entries: readonly (readonly [string, string])[]): string {
	return `({ ${entries.map(([key, text]) => `${JSON.stringify(key)}: ${text}`).join(', ')} })`
}

function styleObject(style: Style): string {
	return object([
		...[...style].map(([key, atoms]) => {
			const classes = atoms.filter((a) => !a.dynamic).map((a) => a.className)
			return [
				key,
				classes.length ? JSON.stringify(classes.join(' ')) : 'null',
			] as const
		}),
		FLAG,
	])
}

/**
 * `(w) => ({ width: w })` keeps its parameters and each expression, in the authored order and
 * once each; the helper pairs their values with the classes that read them.
 */
function dynamicFunction(
	module: Module,
	entry: DynamicStyle,
	helper: Helper,
): string {
	const { expressions, fn, style } = entry
	if (fn.type !== 'ArrowFunctionExpression')
		throw new StylexError('Not a dynamic style.')
	const slots: string[] = []
	for (const [key, atoms] of style)
		for (const { className: name, dynamic } of atoms)
			if (dynamic)
				slots.push(
					JSON.stringify([
						key,
						name,
						dynamic.variable,
						dynamic.index,
						dynamic.unit,
					]),
				)
	const params = module.code.slice(fn.start, fn.body.start)
	const values = expressions.map(
		(node) => `(${module.code.slice(node.start, node.end)})`,
	)
	return `${params}${helper(DYNAMIC)}(${styleObject(style)}, [${slots.join(', ')}], [${values.join(', ')}])`
}
