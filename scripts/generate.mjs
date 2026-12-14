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
const api = JSON.parse(readFileSync(join(root, 'api.json'), 'utf8'));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// Operations whose public method is written by hand in src/resources.ts: they
// upload, download, poll or send a file. Each still gets a typed method here,
// named after its operation id and protected, for the hand-written one to call.
const HAND_WRITTEN = new Set([
  'v1.uploads.store',
  'v1.uploads.resume',
  'v1.uploads.finalize',
  'v1.videos.audio-track-uploads.store',
  'v1.videos.audio-track-uploads.finalize',
  'v1.exports.store',
  'v1.exports.show',
  'v1.operations.show',
  'v1.videos.assets.store',
  'v1.assets.update',
  'v1.videos.export',
  'v1.videos.index',
]);

// The spec types these query parameters as one string. The API reads each as a
// comma-separated list, so the SDK takes an array.
const COMMA_LISTS = new Set(['filter[tags]', 'filter[origin]', 'filter[custom_fields_missing]', 'tiers']);

// The spec describes `include` only in its introduction, so the calls that take
// it are named here. Many more answers can carry `included`; these are the two
// every Lakeview SDK offers it on.
const TAKES_INCLUDE = new Set(['v1.videos.show', 'v1.folders.show']);

const camel = (name) => name.replace(/[_-]+([a-z0-9])/g, (_, c) => c.toUpperCase());
const pascal = (name) => camel(name).replace(/^./, (c) => c.toUpperCase());

function modelName(schemaName) {
  if (schemaName.endsWith('Resource')) return schemaName.slice(0, -'Resource'.length);
  if (schemaName.endsWith('Data')) return `${schemaName.slice(0, -'Data'.length)}Params`;
  if (schemaName.endsWith('Request')) return `${schemaName.slice(0, -'Request'.length)}Params`;
  return schemaName;
}

const schemas = Object.fromEntries(api.schemas.map((schema) => [schema.name, schema]));
const field = (type, name) => type.fields.find((candidate) => candidate.name === name);

// The spec lists every field of an Operation's `result` as always sent, but
// what a result holds depends on the kind of work, so each is read as optional.
for (const entry of field(field(schemas.OperationResource, 'attributes'), 'result').fields) entry.required = false;

const doc = (text, indent) => {
  if (!text) return '';
  const lines = String(text).replaceAll('*/', '*\\/').trim().split('\n');
  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`;
  return `${indent}/**\n${lines.map((line) => `${indent} * ${line}`.trimEnd()).join('\n')}\n${indent} */\n`;
};
const propertyKey = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
const orNull = (type, text) => (type.nullable ? `${text} | null` : text);

// A Folder or a field schema has a whole number as its id. The API writes it as
// a number in an attribute such as `folder_id`, and as a string where it is the
// resource's own `id`. A request takes either, so an id read from one answer
// can be passed to the next call as it is.
const NUMERIC_ID = 'number | string';

function objectType(type, indent, extra = '', request = false) {
  const inner = `${indent}  `;
  let out = '{\n' + extra;
  for (const entry of type.fields) {
    out += doc(entry.description, inner);
    const text = request && entry.numeric_id ? orNull(entry, NUMERIC_ID) : tsType(entry, inner);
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
      const options = type.options.map((option) => tsType(option, indent));
      // The API sends an empty map as `[]`; the reader turns that into `{}`.
      const hasMap = options.some((option) => option.startsWith('Record<'));
      return [...new Set(options.filter((option) => !(hasMap && option.endsWith('[]'))))].join(' | ');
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
// an object has, which of them the API always sends, and where maps with
// caller-chosen keys sit, so those keys are left as they are.

function fieldsOf(type, request = false) {
  const fields = {};
  for (const entry of type.fields) {
    const flags = (entry.required ? 1 : 0) | (entry.nullable ? 2 : 0);
    fields[entry.name] = [flags, request && entry.numeric_id ? { i: 1 } : shapeOf(entry)];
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
  const attributes = field(schema, 'attributes');
  let tail = '';
  for (const relationship of schema.resource.relationships) {
    if (field(attributes, relationship.name)) throw new Error(`relationship ${relationship.name} collides with an attribute`);
    const model = included[relationship.type] ?? 'IncludedResource';
    const text = `${relationship.description ? `${relationship.description} ` : ''}Present only when the request asked for it with \`include\`.`;
    tail += doc(text, '  ');
    tail += `  ${camel(relationship.name)}?: ${relationship.many ? `${model}[]` : `${model} | null`};\n`;
  }
  const body = objectType(attributes, '', '  id: string;\n');
  return tail ? `${body.slice(0, -1)}${tail}}` : body;
}

// --- models.ts ---------------------------------------------------------------

const header = '// Generated by scripts/generate.mjs from openapi/v1.json. Do not edit.\n';
let models = `${header}\n/** A resource from \`included\` whose kind the spec leaves open. */\nexport interface IncludedResource {\n  id: string;\n  [key: string]: unknown;\n}\n`;
const shapes = {};

for (const schema of api.schemas) {
  const model = modelName(schema.name);
  models += `\n${doc(schema.description, '')}`;
  if (schema.resource) {
    const attributes = field(schema, 'attributes');
    if (field(attributes, 'id')) throw new Error('a resource has an attribute named id; flattening would lose it');
    models += `export interface ${model} ${resourceType(schema)}\n`;
    shapes[model] = { o: fieldsOf(attributes), j: 1 };
  } else if (schema.kind === 'object') {
    const request = model.endsWith('Params');
    models += `export interface ${model} ${objectType(schema, '', '', request)}\n`;
    shapes[model] = { o: fieldsOf(schema, request) };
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
  const entries = operation.query.map((parameter) => {
    const wire = parameter.name;
    let key = camel(wire.replace(/^filter\[(.*)\]$/, '$1').replace(/\[\]$/, ''));
    let kind = 's';
    let type = prefixModels(notNull(parameter, ''));
    if (wire.includes('<key>')) {
      key = camel(wire.replace(/^filter\[(.*)\.<key>\]$/, '$1'));
      kind = 'map';
      type = 'Record<string, string | number | boolean | string[]>';
    } else if (COMMA_LISTS.has(wire)) {
      kind = 'csv';
      type = 'string[]';
    } else if (parameter.kind === 'array') {
      kind = 'rep';
    } else if (parameter.enum?.join() === 'true') {
      kind = 'true';
      type = 'boolean';
    } else if (parameter.null_word) {
      type = 'number | string | null';
    } else if (parameter.numeric_id) {
      type = NUMERIC_ID;
    }
    return { key, wire, kind, type, required: parameter.required, description: parameter.description };
  });
  if (TAKES_INCLUDE.has(operation.operation_id)) {
    entries.push({ key: 'include', wire: 'include', kind: 'csv', type: 'string[]', required: false, description: 'Relationships to return with the resource, by name.' });
  }
  return entries;
}

function resultOf(answer) {
  if (!answer) return { kind: 'none', type: 'void' };
  if (!schemas[answer.model]?.resource) return { kind: 'document', shape: shapeOf(answer), type: prefixModels(tsType(answer, '  ')) };
  const model = modelName(answer.model);
  const meta = field(answer, 'meta');
  const metaType = meta && `meta${meta.required ? '' : '?'}: ${prefixModels(tsType(meta, '    '))}`;
  if (answer.form === 'pages' || answer.form === 'cursor') return { kind: answer.form, model, type: `List<M.${model}>` };
  if (answer.form === 'list' && !meta) return { kind: 'all', model, type: `List<M.${model}>` };
  if (answer.form === 'list') return { kind: 'listWithMeta', model, meta: shapeOf(meta), type: `{ data: M.${model}[]; ${metaType} }` };
  if (meta) return { kind: 'one', model, meta: shapeOf(meta), type: `M.${model} & { ${metaType} }` };
  return { kind: 'one', model, type: `M.${model}` };
}

function bodyOf(body) {
  if (!body) return null;
  const multipart = body.content_type === 'multipart/form-data';
  const fields = (body.kind === 'ref' ? schemas[body.schema] : body).fields ?? [];
  return {
    multipart,
    shape: multipart ? null : shapeOf(body),
    type: multipart ? 'FormData' : prefixModels(tsType(body, '  ')),
    required: body.required || fields.some((entry) => entry.required),
  };
}

const operations = api.operations.map((operation) => ({
  id: operation.operation_id,
  method: operation.http_method,
  path: operation.path,
  row: operation,
  result: resultOf(operation.answer),
  body: bodyOf(operation.body),
  pathParams: operation.path_params.map((name) => (name.endsWith('Id') ? name : `${name}Id`)),
  query: queryOf(operation),
  summary: operation.summary,
  description: operation.description,
}));

// --- ops.ts and resources.ts -------------------------------------------------

const opKey = (id) => camel(id.replace(/^v1\./, '').replace(/[.-]+/g, '_'));
let ops = `${header}import type { OperationSpec, Shape } from '../wire.ts';\n\n`;
ops += `export const SHAPES: Record<string, Shape> = ${JSON.stringify(shapes)};\n\n`;
ops += `/** JSON:API type to the name of the shape that reads it, for resources in \`included\`. */\nexport const INCLUDED: Record<string, string> = ${JSON.stringify(included)};\n\n`;
ops += 'export const OPS = {\n';
for (const operation of operations) {
  const spec = {
    id: operation.id,
    method: operation.method,
    path: operation.path,
    query: Object.fromEntries(operation.query.map((entry) => [entry.key, [entry.wire, entry.kind]])),
    body: operation.body ? (operation.body.multipart ? 'multipart' : operation.body.shape) : undefined,
    result: operation.result.kind,
    model: operation.result.model,
    shape: operation.result.shape ?? undefined,
    meta: operation.result.meta ?? undefined,
  };
  ops += `  ${opKey(operation.id)}: ${JSON.stringify(spec)},\n`;
}
ops += '} satisfies Record<string, OperationSpec>;\n';

// Path parameters that name a resource whose id is a whole number, as the SDK spells them: `folderId`.
const numericPathIds = new Set(
  api.schemas
    .filter((schema) => schema.resource)
    .flatMap((schema) => field(schema, 'attributes').fields)
    .filter((entry) => entry.numeric_id)
    .map((entry) => camel(entry.name)),
);

const resourceNames = [...new Set(api.operations.map((operation) => operation.resource))].sort();
let resources = `${header}import { ResourceBase } from '../base.ts';\nimport type { RequestOptions } from '../http.ts';\nimport type { List } from '../list.ts';\nimport type * as M from './models.ts';\nimport { OPS } from './ops.ts';\n`;
let paramTypes = '';

for (const resource of resourceNames) {
  resources += `\nexport class ${pascal(resource)}Operations extends ResourceBase {\n`;
  const seen = new Set();
  for (const operation of operations.filter((candidate) => candidate.row.resource === resource)) {
    const handWritten = HAND_WRITTEN.has(operation.id);
    const name = handWritten ? `op${pascal(opKey(operation.id))}` : operation.row.method;
    if (seen.has(name)) throw new Error(`${resource}.${name} is named twice; add its operations to HAND_WRITTEN`);
    seen.add(name);

    const args = operation.pathParams.map((param) => `${param}: ${numericPathIds.has(param) ? 'number | string' : 'string'}`);
    const hasQuery = operation.query.length > 0;
    // The SDK sends `params` either as the query or as the body, never split between the two.
    if (hasQuery && operation.body) throw new Error(`${operation.id} takes query parameters and a body`);
    let paramsType = null;
    if (hasQuery) {
      paramsType = `${pascal(resource)}${pascal(operation.row.method)}Params`;
      if (paramTypes.includes(`export type ${paramsType} =`)) throw new Error(`${paramsType} is named twice`);
      const fields = operation.query
        .map((entry) => `${doc(entry.description, '  ')}  ${entry.key}${entry.required ? '' : '?'}: ${entry.type};\n`)
        .join('');
      paramTypes += `\nexport type ${paramsType} = {\n${fields}};\n`;
    } else if (operation.body) {
      paramsType = operation.body.type;
    }
    if (paramsType) {
      const required = operation.body?.required || operation.query.some((entry) => entry.required);
      args.push(`params${required ? '' : '?'}: ${paramsType}`);
    }
    args.push('options?: RequestOptions');

    const call = { none: 'sendNone', one: 'sendOne', document: 'sendOne', listWithMeta: 'sendOne', pages: 'sendList', cursor: 'sendList', all: 'sendList' }[operation.result.kind];
    const isList = call === 'sendList';
    const returns = isList ? operation.result.type : `Promise<${operation.result.type}>`;
    const summary = [operation.summary, operation.description].filter(Boolean).join('\n\n');
    resources += doc(summary, '  ');
    resources += `  ${handWritten ? 'protected ' : ''}${name}(${args.join(', ')}): ${returns} {\n`;
    resources += `    return this.${call}(OPS.${opKey(operation.id)}, [${operation.pathParams.join(', ')}], ${paramsType ? 'params' : 'undefined'}, options);\n  }\n\n`;
  }
  resources = `${resources.trimEnd()}\n}\n`;
}
resources += paramTypes;

const files = {
  'src/generated/models.ts': models,
  'src/generated/ops.ts': ops,
  'src/generated/resources.ts': resources,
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
if (!check) console.log(`generate: ${operations.length} operations, ${api.schemas.length} schemas`);
