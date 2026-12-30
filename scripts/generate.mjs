#!/usr/bin/env node
// Writes src/generated/ from api.json, the hub's reading of the API spec: the
// model types, the wire shapes the SDK reads and writes them through, and one
// method per API operation. The SDK's version comes from package.json.
//
//   node scripts/generate.mjs           write the files
//   node scripts/generate.mjs --check   exit 1 when a file differs from what would be written
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// `--api=<file>` reads another file in place of api.json, for the test of what stops the generator.
const apiFile = process.argv.find((argument) => argument.startsWith('--api='))?.slice('--api='.length);
const api = JSON.parse(readFileSync(apiFile ?? join(root, 'api.json'), 'utf8'));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const camel = (name) => name.replace(/[_-]+([a-z0-9])/g, (_, c) => c.toUpperCase());
const pascal = (name) => camel(name).replace(/^./, (c) => c.toUpperCase());

function modelName(schemaName) {
  if (schemaName.endsWith('Resource')) return schemaName.slice(0, -'Resource'.length);
  if (schemaName.endsWith('Data')) return `${schemaName.slice(0, -'Data'.length)}Params`;
  if (schemaName.endsWith('Request')) return `${schemaName.slice(0, -'Request'.length)}Params`;
  return schemaName;
}

/**
 * Stops the generator when it would print one name for two things. TypeScript merges two
 * interfaces of one name and lets a later object key replace an earlier one, so the SDK
 * would compile and send or read the wrong fields.
 */
function claim(names, name, what) {
  if (names.has(name)) throw new Error(`${what} would be the second thing named ${name}; rename one of them in the API spec or in names.json`);
  names.add(name);
}

const schemas = Object.fromEntries(api.schemas.map((schema) => [schema.name, schema]));
const field = (type, name) => type.fields.find((candidate) => candidate.name === name);
/** A resource's attributes as an object type, also when the spec names them as another schema. */
function attributesOf(schema) {
  const attributes = field(schema, 'attributes');
  return attributes.kind === 'ref' ? schemas[attributes.schema] : attributes;
}

const doc = (text, indent) => {
  if (!text) return '';
  const lines = String(text).replaceAll('*/', '*\\/').trim().split('\n');
  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`;
  return `${indent}/**\n${lines.map((line) => `${indent} * ${line}`.trimEnd()).join('\n')}\n${indent} */\n`;
};
const propertyKey = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
const orNull = (type, text) => (type.nullable ? `${text} | null` : text);

function objectType(type, indent, extra = '') {
  const inner = `${indent}  `;
  let out = '{\n' + extra;
  for (const entry of type.fields) {
    out += doc(entry.description, inner);
    const text = tsType(entry, inner);
    out += `${inner}${propertyKey(camel(entry.name))}${entry.required ? '' : '?'}: ${text};\n`;
  }
  return `${out}${indent}}`;
}

function tsType(type, indent = '') {
  // A value the spec types as nothing but null.
  if (type.kind === 'any' && type.nullable) return 'null';
  return orNull(type, notNull(type, indent));
}

function notNull(type, indent) {
  if ('const' in type) return JSON.stringify(type.const);
  if (type.enum) return type.enum.map((word) => JSON.stringify(word)).join(' | ');
  switch (type.kind) {
    case 'ref':
      return modelName(type.schema);
    case 'union': {
      return [...new Set(type.options.map((option) => tsType(option, indent)))].join(' | ');
    }
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array': {
      const item = type.items ? tsType(type.items, indent) : 'unknown';
      return /[ |]/.test(item) && !item.startsWith('{') && !item.startsWith('Record<') ? `(${item})[]` : `${item}[]`;
    }
    case 'object':
      return objectType(type, indent);
    case 'map':
      return `Record<string, ${type.values ? tsType(type.values, indent) : 'unknown'}>`;
    default:
      return 'unknown';
  }
}

// --- wire shapes -----------------------------------------------------------
// A shape says how to turn one wire value into its model and back: which keys
// an object has, which of them the API always sends, which hold a credential,
// and where maps with caller-chosen keys sit, so those keys are left as they are.

const emptyValueFlags = { boolean: 8, integer: 16, number: 16, array: 32 };

function fieldsOf(type) {
  const fields = {};
  for (const entry of type.fields) {
    const flags = (entry.required ? 1 : 0) | (entry.nullable ? 2 : 0) | (entry.secret ? 4 : 0);
    const empty = entry.required && !entry.nullable ? emptyValueFlags[entry.kind] ?? 0 : 0;
    fields[entry.name] = [flags | empty, shapeOf(entry)];
  }
  return fields;
}

function shapeOf(type) {
  switch (type?.kind) {
    case 'ref':
      return schemas[type.schema].kind === 'object' ? { r: modelName(type.schema) } : null;
    case 'union':
      return type.options.map(shapeOf).find(Boolean) ?? null;
    case 'array': {
      const item = shapeOf(type.items);
      return item ? { l: item } : null;
    }
    case 'object':
      return { o: fieldsOf(type) };
    case 'map':
      // Keys of a map are data (a custom field's key, a stage's name): keep them.
      return { m: shapeOf(type.values) };
    default:
      return null;
  }
}

const included = Object.fromEntries(api.resource_types.map(({ type, schema }) => [type, modelName(schema)]));

function resourceType(schema) {
  const attributes = attributesOf(schema);
  let tail = '';
  for (const relationship of schema.resource.relationships) {
    if (field(attributes, relationship.name)) throw new Error(`relationship ${relationship.name} collides with an attribute`);
    const model = included[relationship.type] ?? 'IncludedResource';
    const text = `${relationship.description ? `${relationship.description} ` : ''}Present only when the request asked for it with \`include\`.`;
    tail += doc(text, '  ');
    tail += `  ${camel(relationship.name)}?: ${relationship.many ? `${model}[]` : `${model} | null`};\n`;
  }
  for (const entry of ownMeta(schema)) {
    if (field(attributes, entry.name) || schema.resource.relationships.some((relationship) => relationship.name === entry.name)) {
      throw new Error(`the resource's meta field ${entry.name} collides with an attribute or a relationship`);
    }
    tail += doc(entry.description, '  ');
    tail += `  ${camel(entry.name)}${entry.required ? '' : '?'}: ${tsType(entry, '  ')};\n`;
  }
  const body = objectType(attributes, '', '  id: string;\n');
  return tail ? `${body.slice(0, -1)}${tail}}` : body;
}

/**
 * The fields of the `meta` a resource carries itself, which the model holds beside its
 * attributes. A field is always sent only when the spec requires both the `meta` and the field.
 */
function ownMeta(schema) {
  const meta = field(schema, 'meta');
  return (meta?.fields ?? []).map((entry) => ({ ...entry, required: meta.required && entry.required }));
}

// --- models.ts ---------------------------------------------------------------

const header = '// Generated by scripts/generate.mjs from api.json. Do not edit.\n';
let models = `${header}\n/** A resource from \`included\` whose kind the spec leaves open. */\nexport interface IncludedResource {\n  id: string;\n  [key: string]: unknown;\n}\n`;
const shapes = {};
const typeNames = new Set(['IncludedResource']);

for (const schema of api.schemas) {
  const model = modelName(schema.name);
  claim(typeNames, model, `the schema ${schema.name}`);
  models += `\n${doc(schema.description, '')}`;
  if (schema.resource) {
    const attributes = attributesOf(schema);
    if (field(attributes, 'id')) throw new Error('a resource has an attribute named id; flattening would lose it');
    models += `export interface ${model} ${resourceType(schema)}\n`;
    const own = ownMeta(schema);
    shapes[model] = { o: fieldsOf(attributes), j: 1, ...(own.length ? { t: fieldsOf({ fields: own }) } : {}) };
  } else if (schema.kind === 'object') {
    models += `export interface ${model} ${objectType(schema, '')}\n`;
    shapes[model] = { o: fieldsOf(schema) };
  } else {
    models += `export type ${model} = ${tsType(schema)};\n`;
  }
}

// --- operations --------------------------------------------------------------

const known = new Set(api.schemas.map((schema) => modelName(schema.name)));

/** Model names inside a type written for resources.ts, where the models are imported as `M`. */
const prefixModels = (type) =>
  type.replace(/(?<![\w.'"])([A-Z]\w+)(?![\w'"]*:)/g, (match) => (known.has(match) ? `M.${match}` : match));

function queryOf(operation) {
  const keys = new Set();
  return operation.query.map((parameter) => {
    const wire = parameter.name;
    let key = camel(wire.replace(/^filter\[(.*)\]$/, '$1').replace(/\[\]$/, ''));
    let kind = 's';
    let type = prefixModels(notNull(parameter, ''));
    if (wire.includes('<key>')) {
      key = camel(wire.replace(/^filter\[(.*)\.<key>\]$/, '$1'));
      kind = 'map';
      type = 'Record<string, string | number | boolean | string[]>';
    } else if (parameter.comma_list) {
      kind = 'csv';
    } else if (parameter.kind === 'array') {
      kind = 'rep';
    } else if (parameter.enum?.join() === 'true') {
      kind = 'true';
      type = 'boolean';
    } else if (parameter.null_word) {
      type = 'string | null';
    }
    claim(keys, key, `the query parameter ${wire} of ${operation.operation_id}`);
    return { key, wire, kind, type, required: parameter.required, description: parameter.description };
  });
}

function resultOf(answer) {
  if (!answer) return { kind: 'none', type: 'void' };
  const model = modelName(answer.model);
  if (answer.form === 'one') return { kind: 'one', model, type: `M.${model}` };
  if (['list', 'pages', 'cursor'].includes(answer.form)) return { kind: answer.form, model, type: `List<M.${model}>` };
  throw new Error(`an answer of the form ${answer.form} has no reader`);
}

function bodyOf(body) {
  if (!body) return null;
  const multipart = body.content_type === 'multipart/form-data';
  const schema = body.kind === 'ref' ? schemas[body.schema] : body;
  const fields = schema.fields ?? [];
  return {
    multipart,
    // Null for a body that is no JSON object, which has no keys to tell from query parameters.
    keys: !multipart && schema.kind === 'object' ? fields.map((entry) => camel(entry.name)) : null,
    shape: multipart ? null : shapeOf(body),
    type: multipart ? 'FormData' : prefixModels(tsType(body, '  ')),
    required: body.required || fields.some((entry) => entry.required),
  };
}

// A call that also answers a dry run is two operations here: the call, and its dry run, which reads the dry run's own answer.
const operations = api.operations.flatMap((operation) => {
  const call = {
    id: operation.operation_id,
    key: camel(operation.operation_id.replace(/^v1\./, '').replace(/[.-]+/g, '_')),
    resource: operation.resource,
    name: operation.method,
    method: operation.http_method,
    path: operation.path,
    result: resultOf(operation.answer),
    body: bodyOf(operation.body),
    pathParams: operation.path_params.map((name) => (name.endsWith('Id') ? name : `${name}Id`)),
    query: queryOf(operation),
    summary: [operation.summary, operation.description].filter(Boolean).join('\n\n'),
  };
  if (!operation.dry_run) return [call];
  const dryRun = {
    ...call,
    key: `${call.key}DryRun`,
    name: `${call.name}DryRun`,
    result: resultOf(operation.dry_run_answer),
    dryRun: true,
    summary: `What \`${call.name}()\` with the same arguments would cost. Nothing is changed.`,
  };
  return [call, dryRun];
});

// --- codes.ts ----------------------------------------------------------------

const errorCodes = field(field(schemas.ApiError, 'errors').items, 'code').enum;

// --- ops.ts and resources.ts -------------------------------------------------

let ops = `${header}import type { OperationSpec, Shape } from '../wire.ts';\n\n`;
ops += `export const SHAPES: Record<string, Shape> = ${JSON.stringify(shapes)};\n\n`;
ops += `/** JSON:API type to the name of the shape that reads it, for resources in \`included\`. */\nexport const INCLUDED: Record<string, string> = ${JSON.stringify(included)};\n\n`;
ops += 'export const OPS = {\n';
const opKeys = new Set();
for (const operation of operations) {
  claim(opKeys, operation.key, `the operation ${operation.id}`);
  const spec = {
    id: operation.id,
    method: operation.method,
    path: operation.path,
    query: Object.fromEntries(operation.query.map((entry) => [entry.key, [entry.wire, entry.kind]])),
    body: operation.body ? (operation.body.multipart ? 'multipart' : operation.body.shape) : undefined,
    result: operation.result.kind,
    model: operation.result.model,
    dryRun: operation.dryRun,
  };
  ops += `  ${operation.key}: ${JSON.stringify(spec)},\n`;
}
ops += '} satisfies Record<string, OperationSpec>;\n';

const resourceNames = [...new Set(operations.map((operation) => operation.resource))].sort();
let resources = `${header}import { ResourceBase } from '../base.ts';\nimport type { Http, RequestOptions } from '../http.ts';\nimport type { List } from '../list.ts';\nimport type * as M from './models.ts';\nimport { OPS } from './ops.ts';\n`;
let paramTypes = '';

for (const resource of resourceNames) {
  resources += `\nexport class ${pascal(resource)}Operations extends ResourceBase {\n`;
  const seen = new Set();
  for (const operation of operations.filter((candidate) => candidate.resource === resource)) {
    const name = operation.name;
    claim(seen, name, `the method ${resource}.${name} of ${operation.id}`);

    const args = operation.pathParams.map((param) => `${param}: string`);
    const hasQuery = operation.query.length > 0;
    let paramsType = null;
    if (hasQuery) {
      paramsType = `${pascal(resource)}${pascal(name)}Params`;
      claim(typeNames, paramsType, `the parameters of ${operation.id}`);
      // One `params` object carries both. The SDK sends each query parameter in the address and every other key as the body, so no key may mean both.
      const shared = operation.query.find((entry) => operation.body?.keys?.includes(entry.key));
      if (operation.body && !operation.body.keys) throw new Error(`${operation.id} takes query parameters and a body that is no JSON object`);
      if (shared) throw new Error(`${operation.id} has a query parameter and a body field that are both ${shared.key}`);
      const fields = operation.query
        .map((entry) => `${doc(entry.description, '  ')}  ${entry.key}${entry.required ? '' : '?'}: ${entry.type};\n`)
        .join('');
      paramTypes += `\nexport type ${paramsType} = ${operation.body ? `${operation.body.type} & ` : ''}{\n${fields}};\n`;
    } else if (operation.body) {
      paramsType = operation.body.type;
    }
    if (paramsType) {
      const required = operation.body?.required || operation.query.some((entry) => entry.required);
      args.push(`params${required ? '' : '?'}: ${paramsType}`);
    }
    args.push('options?: RequestOptions');

    // A List sends nothing until it is read and asks again on each read, which suits only a GET: a write that answers with many is sent at once.
    const write = operation.method !== 'GET' && operation.result.kind !== 'none' && operation.result.kind !== 'one';
    const call = write ? 'sendMany' : { none: 'sendNone', one: 'sendOne', list: 'sendList', pages: 'sendList', cursor: 'sendList' }[operation.result.kind];
    const returns = write ? `Promise<M.${operation.result.model}[]>` : call === 'sendList' ? operation.result.type : `Promise<${operation.result.type}>`;
    resources += doc(operation.summary, '  ');
    resources += `  ${name}(${args.join(', ')}): ${returns} {\n`;
    resources += `    return this.${call}(OPS.${operation.key}, [${operation.pathParams.join(', ')}], ${paramsType ? 'params' : 'undefined'}, options);\n  }\n\n`;
  }
  resources = `${resources.trimEnd()}\n}\n`;
}

resources += `\n/** One property for each part of the API. \`parts\` replaces the ones that also have calls written by hand. */\nexport class GeneratedClient {\n`;
for (const resource of resourceNames) resources += `  readonly ${resource}: ${pascal(resource)}Operations;\n`;
resources += `\n  constructor(http: Http, parts: Partial<GeneratedClient> = {}) {\n`;
for (const resource of resourceNames) resources += `    this.${resource} = parts.${resource} ?? new ${pascal(resource)}Operations(http);\n`;
resources += `  }\n}\n`;
resources += paramTypes;

const files = {
  'src/generated/models.ts': models,
  'src/generated/ops.ts': ops,
  'src/generated/resources.ts': resources,
  'src/generated/codes.ts': `${header}\n/** The error codes the API documents. An error answer with any other code has the kind \`unknown\`. */\nexport const API_ERROR_CODES = ${JSON.stringify(errorCodes)} as const;\n\nexport type ApiErrorCode = (typeof API_ERROR_CODES)[number];\n`,
  'src/generated/version.ts': `// Generated by scripts/generate.mjs from package.json. Do not edit.\n\nexport const VERSION = ${JSON.stringify(version)};\n`,
};

const check = process.argv.includes('--check');
let stale = false;
for (const [file, content] of Object.entries(files)) {
  const target = join(root, file);
  if (check) {
    if (!existsSync(target) || readFileSync(target, 'utf8') !== content) {
      console.error(`generate: ${file} is not what api.json and package.json produce; run node scripts/generate.mjs`);
      stale = true;
    }
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
if (stale) process.exit(1);
if (!check) console.log(`generate: ${api.operations.length} operations, ${api.schemas.length} schemas`);
