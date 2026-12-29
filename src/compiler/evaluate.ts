import type { Node } from 'oxc-parser'

import type { Rule } from './rule.ts'

import { isRelation, when } from './condition.ts'
import { locate, StylexError } from './error.ts'
import {
	createTheme,
	defineVars,
	keyframes,
	positionTry,
	typed,
	Typed,
	VarGroup,
	type VarOptions,
	viewTransitionClass,
} from './globals.ts'
import { hash } from './hash.ts'
import { apiName, eachChild, type Module, unwrap } from './module.ts'
import {
	compileStyle,
	Dynamic,
	Fallbacks,
	type RawStyle,
	type Style,
} from './style.ts'
import { firstThatWorks } from './value.ts'

/** Thrown when evaluation needs an import nobody has resolved yet; the caller resolves and retries. */
export class Unresolved extends Error {
	readonly specifier: string
	readonly importer: string
	constructor(specifier: string, importer: string) {
		super(`Unresolved import ${specifier}`)
		this.specifier = specifier
		this.importer = importer
	}
}

export type Program = VarOptions & {
	/** The module a specifier leads to; throws `Unresolved` when it is not known yet. */
	load(specifier: string, importer: string): Module
	/** What `stylex.defineVars` in this file derives names from: package name and path. */
	fileId(file: string): string
	values: Map<string, Evaluated>
}

/** A value with everything the sheet needs for it to mean something. */
export type Evaluated = {
	value: unknown
	rules: Map<string, Rule>
	files: Set<string>
}

/** `stylex.defineMarker()`: a class other elements' conditions look for. */
export class Marker {
	readonly className: string
	constructor(className: string) {
		this.className = className
	}
}
export class Theme {
	readonly className: string
	readonly group: string
	constructor(className: string, group: string) {
		this.className = className
		this.group = group
	}
}
export type DynamicStyle = { style: Style; fn: Node; expressions: Node[] }
/** What `stylex.create` returns. */
export class Styles {
	readonly entries: ReadonlyMap<string, Style | DynamicStyle>
	constructor(entries: ReadonlyMap<string, Style | DynamicStyle>) {
		this.entries = entries
	}
}

class Namespace {
	readonly module: Module
	constructor(module: Module) {
		this.module = module
	}
}
class Fn {
	readonly params: readonly Node[]
	readonly body: Node
	readonly scope: Scope
	constructor(params: readonly Node[], body: Node, scope: Scope) {
		this.params = params
		this.body = body
		this.scope = scope
	}
}

type Scope = {
	module: Module
	locals: ReadonlyMap<string, unknown> | undefined
	/** Parameters of the dynamic style being compiled: known only at run time. */
	unknown?: ReadonlySet<string>
}

const refuse = (message: string): never => {
	throw new StylexError(message)
}

/** Evaluates the static expressions of a program's modules, one value at a time. */
export class Evaluator {
	readonly program: Program
	/** What the value being evaluated has needed so far. */
	#needs: Evaluated = { value: undefined, rules: new Map(), files: new Set() }
	#running = new Set<string>()

	constructor(program: Program) {
		this.program = program
	}

	/** The value a module binds to `name`, with the rules and files it depends on. */
	binding(module: Module, name: string): Evaluated {
		const id = `${module.file}\0${name}`
		const known = this.program.values.get(id)
		if (known) return known
		if (this.#running.has(id))
			refuse(`\`${name}\` in ${module.file} depends on itself.`)
		this.#running.add(id)
		try {
			const found = this.collect(module, () => this.#bind(module, name))
			this.program.values.set(id, found)
			return found
		} finally {
			this.#running.delete(id)
		}
	}

	/** Runs `evaluate`, collecting its rules and files apart from the surrounding value's. */
	collect(module: Module, evaluate: () => unknown): Evaluated {
		const outer = this.#needs
		const own: Evaluated = {
			value: undefined,
			rules: new Map(),
			files: new Set([module.file]),
		}
		this.#needs = own
		try {
			own.value = evaluate()
			return own
		} finally {
			this.#needs = outer
		}
	}

	#use(found: Evaluated): unknown {
		for (const [key, rule] of found.rules) this.#needs.rules.set(key, rule)
		for (const file of found.files) this.#needs.files.add(file)
		return found.value
	}

	#emit = (rule: Rule): void => {
		this.#needs.rules.set(rule.key, rule)
	}

	#bind(module: Module, name: string): unknown {
		const binding = module.bindings.get(name)
		if (!binding)
			return refuse(
				module.namespaces.has(name) || module.named.has(name)
					? `\`${name}\` is used as a value; call it.`
					: `\`${name}\` is not declared at the top level of ${module.file}.`,
			)
		switch (binding.kind) {
			case 'import':
				return this.#import(module, binding.from, binding.name)
			case 'function':
				return new Fn(binding.params, binding.body, {
					module,
					locals: undefined,
				})
			case 'opaque':
				return refuse(
					`\`${name}\` ${binding.why}, so its value is not known when compiling.`,
				)
			case 'value': {
				if (mutates(module, name))
					refuse(
						`\`${name}\` is changed after it is declared; styles read its declaration.`,
					)
				return this.expression(
					binding.init,
					{ module, locals: undefined },
					name,
				)
			}
			default: {
				const never: never = binding
				return never
			}
		}
	}

	#import(module: Module, from: string, name: string): unknown {
		const target = this.program.load(from, module.file)
		this.#needs.files.add(target.file)
		if (name === '*') return new Namespace(target)
		const found = this.#export(target, name)
		if (!found) refuse(`${target.file} has no export \`${name}\`.`)
		return found && this.#use(found)
	}

	#export(module: Module, name: string): Evaluated | undefined {
		const own = module.exports.get(name)
		if (own?.kind === 'local') return this.binding(module, own.name)
		if (own)
			return this.collect(module, () =>
				this.#import(module, own.from, own.name),
			)
		if (name === 'default') return undefined
		for (const from of module.stars) {
			const target = this.program.load(from, module.file)
			const found = this.#export(target, name)
			if (found)
				return { ...found, files: new Set([...found.files, module.file]) }
		}
		return undefined
	}

	/** `name` is the binding the expression initialises: `defineVars` derives its names from it. */
	expression(authored: Node, scope: Scope, name?: string): unknown {
		const node = unwrap(authored)
		return locate(scope.module.file, node, () =>
			this.#expression(node, scope, name),
		)
	}

	#expression(node: Node, scope: Scope, name?: string): unknown {
		switch (node.type) {
			case 'Literal':
				if (node.value instanceof RegExp || typeof node.value === 'bigint')
					return refuse('This literal has no meaning in a style.')
				return node.value
			case 'TemplateLiteral':
				return node.quasis
					.map((quasi, i) => {
						const inner = node.expressions[i]
						return `${quasi.value.cooked ?? ''}${inner ? this.#text(inner, scope) : ''}`
					})
					.join('')
			case 'Identifier':
				return this.#identifier(node.name, scope)
			case 'UnaryExpression': {
				const value = this.expression(node.argument, scope)
				if (node.operator === '!') return !value
				if (node.operator === 'void') return undefined
				if (typeof value !== 'number')
					return refuse(`\`${node.operator}\` needs a number.`)
				if (node.operator === '-') return -value
				if (node.operator === '+') return value
				return refuse(
					`\`${node.operator}\` cannot be evaluated when compiling.`,
				)
			}
			case 'BinaryExpression':
				return binary(
					node.operator,
					this.expression(node.left, scope),
					this.expression(node.right, scope),
				)
			case 'LogicalExpression': {
				const left = this.expression(node.left, scope)
				if (node.operator === '&&')
					return left ? this.expression(node.right, scope) : left
				if (node.operator === '||')
					return left ? left : this.expression(node.right, scope)
				return left ?? this.expression(node.right, scope)
			}
			case 'ConditionalExpression':
				return this.expression(
					this.expression(node.test, scope) ? node.consequent : node.alternate,
					scope,
				)
			case 'ArrayExpression':
				return node.elements.flatMap((element) => {
					if (!element)
						return refuse('An array with holes has no meaning in a style.')
					if (element.type !== 'SpreadElement')
						return [this.expression(element, scope)]
					const inner = this.expression(element.argument, scope)
					return Array.isArray(inner)
						? inner
						: refuse('Only an array can be spread here.')
				})
			case 'ObjectExpression':
				return this.#object(node, scope)
			case 'MemberExpression':
				return this.#member(node, scope)
			case 'ArrowFunctionExpression':
			case 'FunctionExpression':
				if (!node.body || node.async)
					return refuse('This function cannot run when compiling.')
				return new Fn(node.params, node.body, scope)
			case 'CallExpression':
				return this.#call(node, scope, name)
			default:
				return refuse(
					`${node.type} cannot be evaluated when compiling. A style is built from literals, constants, imports of them and small pure functions.`,
				)
		}
	}

	#text(node: Node, scope: Scope): string {
		const value = this.expression(node, scope)
		if (typeof value === 'string' || typeof value === 'number')
			return String(value)
		return locate(scope.module.file, node, () =>
			refuse(
				`Expected a string or a number in a template, got ${kind(value)}.`,
			),
		)
	}

	#identifier(name: string, scope: Scope): unknown {
		if (scope.locals?.has(name)) return scope.locals.get(name)
		if (scope.unknown?.has(name))
			return refuse(
				`\`${name}\` is a parameter; it can only be a property's value.`,
			)
		if (name === 'undefined') return undefined
		return this.#use(this.binding(scope.module, name))
	}

	#object(
		node: Extract<Node, { type: 'ObjectExpression' }>,
		scope: Scope,
	): unknown {
		const out: Record<string, unknown> = {}
		for (const member of node.properties) {
			if (member.type === 'SpreadElement') {
				const inner = this.expression(member.argument, scope)
				if (inner === null || inner === undefined || inner === false) continue
				locate(scope.module.file, member, () =>
					Object.assign(out, spreadable(inner)),
				)
			} else out[this.key(member, scope)] = this.expression(member.value, scope)
		}
		return out
	}

	key(member: Extract<Node, { type: 'Property' }>, scope: Scope): string {
		if (member.kind !== 'init' || member.method)
			return locate(scope.module.file, member, () =>
				refuse('Only plain properties are supported.'),
			)
		if (!member.computed) {
			if (member.key.type === 'Identifier') return member.key.name
			if (member.key.type === 'Literal') return String(member.key.value)
		}
		const text = this.#text(member.key, scope)
		// `[vars.accent]: value` sets the variable itself.
		return /^var\((--[^,()]+)\)$/.exec(text)?.[1] ?? text
	}

	#member(
		node: Extract<Node, { type: 'MemberExpression' }>,
		scope: Scope,
	): unknown {
		const api = apiName(scope.module, node)
		if (api) return refuse(`stylex.${api} is used as a value; call it.`)
		const object = this.expression(node.object, scope)
		if (node.property.type === 'PrivateIdentifier')
			return refuse('Private names are not values.')
		const key =
			!node.computed && node.property.type === 'Identifier'
				? node.property.name
				: this.#text(node.property, scope)
		if ((object === null || object === undefined) && node.optional)
			return undefined
		return this.#property(object, key)
	}

	#property(object: unknown, key: string): unknown {
		if (object instanceof Namespace) {
			const found = this.#export(object.module, key)
			if (!found)
				return refuse(`${object.module.file} has no export \`${key}\`.`)
			return this.#use(found)
		}
		if (object instanceof VarGroup) {
			if (key === '__varGroupHash__') return object.className
			const name = object.vars.get(key)
			return name
				? `var(${name})`
				: refuse(`These variables do not define \`${key}\`.`)
		}
		if (object instanceof Styles)
			return (
				object.entries.get(key) ??
				refuse(`These styles do not define \`${key}\`.`)
			)
		if (typeof object === 'string' || Array.isArray(object)) {
			if (key === 'length') return object.length
			const item: unknown = /^\d+$/.test(key) ? object[Number(key)] : undefined
			return (
				item ??
				refuse(
					`\`.${key}\` of ${kind(object)} cannot be evaluated when compiling.`,
				)
			)
		}
		if (isPlain(object)) {
			if (Object.hasOwn(object, key)) return object[key]
			// Reading a missing key is `undefined` in JavaScript, and a typo in a style.
			return refuse(
				`There is no \`${key}\` here (${Object.keys(object).slice(0, 8).join(', ')}).`,
			)
		}
		return refuse(`Cannot read \`${key}\` of ${kind(object)}.`)
	}

	#call(
		node: Extract<Node, { type: 'CallExpression' }>,
		scope: Scope,
		name?: string,
	): unknown {
		const api = apiName(scope.module, node.callee)
		const args = () =>
			node.arguments.map((arg) =>
				arg.type === 'SpreadElement'
					? refuse('Spread arguments cannot be evaluated when compiling.')
					: this.expression(arg, scope),
			)
		if (api) return this.#api(api, node, args, scope, name)
		const method = unwrap(node.callee)
		if (
			method.type === 'MemberExpression' &&
			!method.computed &&
			method.property.type === 'Identifier' &&
			(isGlobalArray(method.object, scope) ||
				PURE_METHODS.has(method.property.name))
		) {
			if (isGlobalArray(method.object, scope)) {
				const [source, fn] = args()
				if (
					method.property.name !== 'from' ||
					!isPlain(source) ||
					typeof source['length'] !== 'number'
				)
					return refuse(
						'Of Array, only Array.from({ length }, fn) can be evaluated when compiling.',
					)
				return Array.from({ length: source['length'] }, (_, i) =>
					fn instanceof Fn ? this.#run(fn, [undefined, i]) : undefined,
				)
			}
			return this.#method(
				this.expression(method.object, scope),
				method.property.name,
				args(),
			)
		}
		const callee = this.expression(node.callee, scope)
		if (!(callee instanceof Fn))
			return refuse('Only functions declared in the program can be called.')
		return this.#run(callee, args())
	}

	#method(object: unknown, name: string, args: unknown[]): unknown {
		const [first, second] = args
		const index = (v: unknown): v is number | undefined =>
			v === undefined || typeof v === 'number'
		if (name === 'map' && Array.isArray(object) && first instanceof Fn)
			return object.map((item: unknown, i) => this.#run(first, [item, i]))
		if (name === 'join' && Array.isArray(object) && typeof first === 'string') {
			if (object.every((v) => typeof v === 'string' || typeof v === 'number'))
				return object.join(first)
		}
		if (name === 'slice' && index(first) && index(second)) {
			if (typeof object === 'string' || Array.isArray(object))
				return object.slice(first, second)
		}
		return refuse(
			`\`.${name}()\` of ${kind(object)} cannot be evaluated when compiling.`,
		)
	}

	#run(fn: Fn, args: unknown[]): unknown {
		const locals = new Map(fn.scope.locals)
		for (const [i, param] of fn.params.entries()) {
			if (param.type === 'Identifier') locals.set(param.name, args[i])
			else if (
				param.type === 'AssignmentPattern' &&
				param.left.type === 'Identifier'
			)
				locals.set(
					param.left.name,
					args[i] ?? this.expression(param.right, fn.scope),
				)
			else
				return refuse('Only plain parameters can be evaluated when compiling.')
		}
		const scope: Scope = { ...fn.scope, locals }
		if (fn.body.type !== 'BlockStatement')
			return this.expression(fn.body, scope)
		for (const statement of fn.body.body) {
			if (statement.type === 'ReturnStatement')
				return statement.argument
					? this.expression(statement.argument, scope)
					: undefined
			if (
				statement.type !== 'VariableDeclaration' ||
				statement.kind !== 'const'
			)
				return refuse(
					'A function used in styles may only declare constants and return.',
				)
			for (const d of statement.declarations) {
				if (d.id.type !== 'Identifier' || !d.init)
					return refuse('Destructuring cannot be evaluated.')
				locals.set(d.id.name, this.expression(d.init, scope))
			}
		}
		return undefined
	}

	#api(
		api: string,
		node: Extract<Node, { type: 'CallExpression' }>,
		args: () => unknown[],
		scope: Scope,
		name: string | undefined,
	): unknown {
		const named = () => {
			if (!name || scope.locals)
				return refuse(
					`stylex.${api} must initialise a top-level \`const\`; its name comes from it.`,
				)
			return `${this.program.fileId(scope.module.file)}//${name}`
		}
		const [group, member] = api.split('.')
		if (group === 'when' && member) {
			if (!isRelation(member)) return refuse(`stylex.${api} does not exist.`)
			const [state, marker] = args()
			if (typeof state !== 'string')
				return refuse(`stylex.${api} takes a state such as ':hover'.`)
			if (marker !== undefined && !(marker instanceof Marker))
				return refuse(
					`stylex.${api} takes a marker from stylex.defineMarker() second.`,
				)
			return when(member, state, marker?.className ?? DEFAULT_MARKER.className)
		}
		if (group === 'types' && member) return typed(member, args()[0])
		switch (api) {
			case 'create':
				return this.#create(node, scope)
			case 'defineVars': {
				const raw = args()[0]
				const vars = defineVars(
					named(),
					isPlain(raw) ? callThunks(raw, (f) => this.#run(f, [])) : raw,
					this.program,
				)
				for (const rule of vars.rules) this.#emit(rule)
				return vars
			}
			case 'defineConsts': {
				const [raw] = args()
				return isPlain(raw)
					? raw
					: refuse('stylex.defineConsts takes an object.')
			}
			case 'createTheme': {
				const [base, raw] = args()
				const className = createTheme(base, raw, this.#emit)
				return new Theme(
					className,
					base instanceof VarGroup ? base.className : '',
				)
			}
			case 'defineMarker':
				return new Marker(`x${hash(named())}`)
			case 'defaultMarker':
				return DEFAULT_MARKER
			case 'keyframes':
				return keyframes(args()[0], this.#emit)
			case 'positionTry':
				return positionTry(args()[0], this.#emit)
			case 'viewTransitionClass':
				return viewTransitionClass(args()[0], this.#emit)
			case 'firstThatWorks': {
				const values = args().map((v) =>
					typeof v === 'string' || typeof v === 'number'
						? v
						: refuse(
								`stylex.firstThatWorks takes strings and numbers, got ${kind(v)}.`,
							),
				)
				const chosen = firstThatWorks(values)
				return chosen.length === 1 ? chosen[0] : new Fallbacks(chosen)
			}
			case 'props':
				return refuse('stylex.props() is not a style value.')
			default:
				return refuse(`stylex.${api} does not exist.`)
		}
	}

	#create(
		node: Extract<Node, { type: 'CallExpression' }>,
		scope: Scope,
	): Styles {
		const argument = node.arguments[0] && unwrap(node.arguments[0])
		if (argument?.type !== 'ObjectExpression')
			return refuse('stylex.create takes an object literal of styles.')
		const out = new Map<string, Style | DynamicStyle>()
		for (const member of argument.properties) {
			if (member.type === 'SpreadElement') {
				locate(scope.module.file, member, () =>
					refuse('stylex.create cannot spread styles; name each one.'),
				)
				continue
			}
			const key = this.key(member, scope)
			const value = unwrap(member.value)
			locate(scope.module.file, value, () => {
				out.set(
					key,
					value.type === 'ArrowFunctionExpression'
						? this.#dynamic(value, scope)
						: compileStyle(asStyle(this.expression(value, scope)), this.#emit),
				)
			})
		}
		return new Styles(out)
	}

	#dynamic(
		fn: Extract<Node, { type: 'ArrowFunctionExpression' }>,
		scope: Scope,
	): DynamicStyle {
		const params = new Set<string>()
		for (const param of fn.params) {
			if (param.type !== 'Identifier')
				return refuse('A dynamic style takes plain parameters.')
			params.add(param.name)
		}
		const body = unwrap(fn.body)
		if (body.type !== 'ObjectExpression')
			return refuse(
				'A dynamic style returns an object literal: (x) => ({ … }).',
			)
		const expressions: Node[] = []
		const inner: Scope = { ...scope, unknown: params }
		const raw = this.#dynamicObject(body, inner, params, expressions)
		return { style: compileStyle(raw, this.#emit), fn, expressions }
	}

	#dynamicObject(
		node: Extract<Node, { type: 'ObjectExpression' }>,
		scope: Scope,
		params: ReadonlySet<string>,
		expressions: Node[],
	): RawStyle {
		const out: Record<string, unknown> = {}
		for (const member of node.properties) {
			if (member.type === 'SpreadElement') {
				Object.assign(out, spreadable(this.expression(member.argument, scope)))
				continue
			}
			const key = this.key(member, scope)
			const value = unwrap(member.value)
			if (!mentions(value, params)) out[key] = this.expression(value, scope)
			else if (value.type === 'ObjectExpression')
				out[key] = this.#dynamicObject(value, scope, params, expressions)
			else {
				locate(scope.module.file, value, () => refuseApi(scope.module, value))
				out[key] = new Dynamic(expressions.push(value) - 1)
			}
		}
		return asStyle(out)
	}
}

const DEFAULT_MARKER = new Marker('x-default-marker')

const PURE_METHODS = new Set(['join', 'map', 'slice'])

function isGlobalArray(node: Node, scope: Scope): boolean {
	return (
		node.type === 'Identifier' &&
		node.name === 'Array' &&
		!scope.locals?.has('Array') &&
		!scope.module.bindings.has('Array')
	)
}

function callThunks(
	raw: Record<string, unknown>,
	call: (fn: Fn) => unknown,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(raw).map(([key, value]) => [
			key,
			value instanceof Fn
				? call(value)
				: isPlain(value)
					? callThunks(value, call)
					: value,
		]),
	)
}

/** A run-time expression is copied as written, so a StyleX call inside it would never compile. */
function refuseApi(module: Module, node: Node): void {
	if (node.type === 'CallExpression') {
		const api = apiName(module, node.callee)
		if (api)
			refuse(`stylex.${api}() cannot depend on a parameter of a dynamic style.`)
	}
	eachChild(node, (child) => refuseApi(module, child))
}

/** Whether an expression reads one of `names`. */
function mentions(node: Node, names: ReadonlySet<string>): boolean {
	if (node.type === 'Identifier') return names.has(node.name)
	if (node.type === 'MemberExpression' && !node.computed)
		return mentions(node.object, names)
	if (node.type === 'Property' && !node.computed)
		return mentions(node.value, names)
	let found = false
	eachChild(node, (child) => {
		found ||= mentions(child, names)
	})
	return found
}

const mutatedIn = new WeakMap<Module, ReadonlySet<string>>()

/** Whether the module assigns into a constant's value anywhere. */
function mutates(module: Module, name: string): boolean {
	let names = mutatedIn.get(module)
	if (!names) mutatedIn.set(module, (names = mutatedNames(module)))
	return names.has(name)
}

function mutatedNames(module: Module): ReadonlySet<string> {
	const names = new Set<string>()
	const root = (node: Node): void => {
		const inner = unwrap(node)
		if (inner.type === 'MemberExpression') root(inner.object)
		else if (inner.type === 'Identifier') names.add(inner.name)
	}
	const visit = (node: Node): void => {
		if (node.type === 'AssignmentExpression') {
			if (node.left.type === 'MemberExpression') root(node.left)
		} else if (node.type === 'UpdateExpression') {
			if (node.argument.type === 'MemberExpression') root(node.argument)
		} else if (
			node.type === 'CallExpression' &&
			node.callee.type === 'MemberExpression' &&
			node.callee.object.type === 'Identifier' &&
			node.callee.object.name === 'Object' &&
			node.callee.property.type === 'Identifier' &&
			node.callee.property.name === 'assign'
		) {
			if (node.arguments[0]) root(node.arguments[0])
		}
		eachChild(node, visit)
	}
	visit(module.program)
	return names
}

export function isPlain(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === 'object' &&
		value !== null &&
		Object.getPrototypeOf(value) === Object.prototype
	)
}

function spreadable(value: unknown): Record<string, unknown> {
	return isPlain(value)
		? value
		: refuse(`Cannot spread ${kind(value)} into a style.`)
}

function asStyle(value: unknown): RawStyle {
	const check = (inner: unknown): void => {
		if (
			inner instanceof Fallbacks ||
			inner instanceof Dynamic ||
			typeof inner !== 'object' ||
			inner === null
		) {
			if (typeof inner === 'function')
				refuse('A function is not a style value.')
			return
		}
		if (Array.isArray(inner))
			refuse('Use stylex.firstThatWorks() for fallbacks, not an array.')
		if (!isPlain(inner)) refuse(`${kind(inner)} is not a style value.`)
		for (const next of Object.values(inner)) check(next)
	}
	check(value)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above; compileStyle refuses the rest by key
	return isPlain(value)
		? (value as RawStyle)
		: refuse(`A style must be an object, got ${kind(value)}.`)
}

function kind(value: unknown): string {
	if (value === null) return 'null'
	if (Array.isArray(value)) return 'an array'
	if (value instanceof VarGroup) return 'a group of variables'
	if (value instanceof Styles || value instanceof Map) return 'compiled styles'
	if (value instanceof Fn) return 'a function'
	if (value instanceof Marker) return 'a marker'
	if (value instanceof Theme) return 'a theme'
	if (value instanceof Typed) return 'a typed value'
	if (value instanceof Fallbacks) return 'a list of fallbacks'
	return typeof value === 'object'
		? 'an object'
		: `${typeof value} \`${String(value)}\``
}

function binary(operator: string, a: unknown, b: unknown): unknown {
	const isPrimitive = (v: unknown) =>
		typeof v === 'string' || typeof v === 'number'
	if (operator === '===' || operator === '!==')
		return (a === b) === (operator === '===')
	if (operator === '+' && isPrimitive(a) && isPrimitive(b))
		return typeof a === 'number' && typeof b === 'number'
			? a + b
			: `${String(a)}${String(b)}`
	if (typeof a === 'number' && typeof b === 'number')
		switch (operator) {
			case '-':
				return a - b
			case '*':
				return a * b
			case '/':
				return a / b
			case '%':
				return a % b
			case '**':
				return a ** b
			case '<':
				return a < b
			case '>':
				return a > b
			case '<=':
				return a <= b
			case '>=':
				return a >= b
			default:
		}
	return refuse(
		`\`${kind(a)} ${operator} ${kind(b)}\` cannot be evaluated when compiling.`,
	)
}
