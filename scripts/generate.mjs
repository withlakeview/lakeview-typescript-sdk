#!/usr/bin/env node
// Writes src/generated/ from openapi/v1.json and names.json: the model types,
// the wire shapes the SDK reads and writes them through, and one method per
// API operation. The SDK's version comes from package.json.
//
//   node scripts/generate.mjs           write the files
//   node scripts/generate.mjs --check   exit 1 when a file differs from what would be written
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const spec = JSON.parse(readFileSync(join(root, 'openapi/v1.json'), 'utf8'));
const names = JSON.parse(readFileSync(join(root, 'names.json'), 'utf8'));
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

// Meta keys of a list answer that only describe paging. A list hides them.
const PAGE_META = ['last_page', 'next_cursor'];

const camel = (name) => name.replace(/[_-]+([a-z0-9])/g, (_, c) => c.toUpperCase());
const pascal = (name) => camel(name).replace(/^./, (c) => c.toUpperCase());
const refName = (ref) => ref.split('/').pop();

function modelName(schemaName) {
  if (schemaName.endsWith('Resource')) return schemaName.slice(0, -'Resource'.length);
  if (schemaName.endsWith('Data')) return `${schemaName.slice(0, -'Data'.length)}Params`;
  if (schemaName.endsWith('Request')) return `${schemaName.slice(0, -'Request'.length)}Params`;
  return schemaName;
}

const schemas = spec.components.schemas;

// The spec lists every field of an Operation's `result` as always sent, but
// what a result holds depends on the kind of work, so each is read as optional.
schemas.OperationResource.properties.attributes.properties.result.required = [];
const isResource = (schema) => Boolean(schema?.properties?.id && schema.properties.type && schema.type === 'object');

// JSON:API type name to the model that reads it, for resources carried in
// `included`. Several schemas can share a type (a Live Stream and the same
// Live Stream with its credentials); the shortest name is the plain one.
const typeToModel = {};
for (const [name, schema] of Object.entries(schemas)) {
  if (!isResource(schema)) continue;
  const type = schema.properties.type.const ?? schema.properties.type.enum?.[0];
  if (!type) continue;
  const current = typeToModel[type];
  if (!current || modelName(name).length < current.length) typeToModel[type] = modelName(name);
}

const typesOf = (schema) => (Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []);
const isNullable = (schema) =>
  typesOf(schema).includes('null') ||
  (schema.enum?.includes(null) ?? false) ||
  (schema.anyOf?.some((member) => member.type === 'null') ?? false);

/** An `anyOf` whose members are all objects with properties reads as one object: every property, required only when all members require it. */
function mergedObject(schema) {
  const members = schema.anyOf;
  if (!members || members.length < 2 || !members.every((member) => member.properties)) return null;
  const properties = {};
  // The first member that describes a property wins: a later one may leave its type open.
  for (const member of members) Object.assign(properties, { ...member.properties, ...properties });
  const required = Object.keys(properties).filter((key) => members.every((member) => member.required?.includes(key)));
  return { type: 'object', properties, required };
}

// A Folder or a field schema has a whole number as its id. The API writes it as
// a number in an attribute such as `folder_id`, and as a string where it is the
// resource's own `id`. A request takes either, so an id read from one answer
// can be passed to the next call as it is.
const isNumericId = (wire, schema) => /(^|_)id$/.test(wire) && typesOf(schema).includes('integer');
const numericIdType = (schema) => `number | string${isNullable(schema) ? ' | null' : ''}`;

const literal = (value) => (value === null ? 'null' : JSON.stringify(value));
const doc = (text, indent) => {
  if (!text) return '';
  const lines = String(text).replaceAll('*/', '*\\/').trim().split('\n');
  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`;
  return `${indent}/**\n${lines.map((line) => `${indent} * ${line}`.trimEnd()).join('\n')}\n${indent} */\n`;
};
const propertyKey = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

function objectType(schema, indent, extra = '', request = false) {
  const required = new Set(schema.required ?? []);
  const inner = `${indent}  `;
  let out = '{\n' + extra;
  for (const [wire, property] of Object.entries(schema.properties ?? {})) {
    out += doc(property.description, inner);
    const type = request && isNumericId(wire, property) ? numericIdType(property) : tsType(property, inner);
    out += `${inner}${propertyKey(camel(wire))}${required.has(wire) ? '' : '?'}: ${type};\n`;
  }
  return `${out}${indent}}`;
}

function tsType(schema, indent = '') {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.$ref) return modelName(refName(schema.$ref));
  const merged = mergedObject(schema);
  if (merged) return objectType(merged, indent);
  if (schema.anyOf || schema.oneOf) {
    const members = (schema.anyOf ?? schema.oneOf).map((member) => tsType(member, indent));
    // The API sends an empty map as `[]`; the reader turns that into `{}`.
    const hasMap = members.some((member) => member.startsWith('Record<'));
    return [...new Set(members.filter((member) => !(hasMap && member.endsWith('[]'))))].join(' | ');
  }
  if ('const' in schema) return literal(schema.const);
  if (schema.enum) return schema.enum.map(literal).join(' | ');
  const kinds = typesOf(schema).map((kind) => {
    if (kind === 'null') return 'null';
    if (kind === 'string') return 'string';
    if (kind === 'integer' || kind === 'number') return 'number';
    if (kind === 'boolean') return 'boolean';
    if (kind === 'array') {
      const item = tsType(schema.items, indent);
      return /[ |]/.test(item) && !item.startsWith('{') && !item.startsWith('Record<') ? `(${item})[]` : `${item}[]`;
    }
    if (kind === 'object') {
      if (schema.properties) return objectType(schema, indent);
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        return `Record<string, ${tsType(schema.additionalProperties, indent)}>`;
      }
      return 'Record<string, unknown>';
    }
    return 'unknown';
  });
  return kinds.length ? [...new Set(kinds)].join(' | ') : 'unknown';
}

// --- wire shapes -----------------------------------------------------------
// A shape says how to turn one wire value into its model and back: which keys
// an object has, which of them the API always sends, and where maps with
// caller-chosen keys sit, so those keys are left as they are.

function fieldsOf(schema, request = false) {
  const required = new Set(schema.required ?? []);
  const fields = {};
  for (const [wire, property] of Object.entries(schema.properties ?? {})) {
    const flags = (required.has(wire) ? 1 : 0) | (isNullable(property) ? 2 : 0);
    fields[wire] = [flags, request && isNumericId(wire, property) ? { i: 1 } : shapeOf(property)];
  }
  return fields;
}

function shapeOf(schema) {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.$ref) {
    const target = schemas[refName(schema.$ref)];
    return target.type === 'object' ? { r: modelName(refName(schema.$ref)) } : null;
  }
  const merged = mergedObject(schema);
  if (merged) return { o: fieldsOf(merged) };
  if (schema.anyOf || schema.oneOf) {
    for (const member of schema.anyOf ?? schema.oneOf) {
      const shape = member.type === 'array' && !member.items ? null : shapeOf(member);
      if (shape) return shape;
    }
    return null;
  }
  const kinds = typesOf(schema);
  if (kinds.includes('array')) {
    const item = shapeOf(schema.items);
    return item ? { l: item } : null;
  }
  if (kinds.includes('object')) {
    if (schema.properties) return { o: fieldsOf(schema) };
    // Keys of a map are data (a custom field's key, a stage's name): keep them.
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      return { m: shapeOf(schema.additionalProperties) };
    }
    return { m: null };
  }
  return null;
}

function relationshipsOf(schema) {
  const relationships = {};
  for (const [name, relationship] of Object.entries(schema.properties.relationships?.properties ?? {})) {
    const data = relationship.properties?.data ?? {};
    const many = typesOf(data).includes('array');
    const linkage = many ? data.items : data;
    const type = linkage?.properties?.type?.const ?? linkage?.properties?.type?.enum?.[0] ?? null;
    relationships[name] = { many, model: type ? (typeToModel[type] ?? null) : null, description: relationship.description };
  }
  return relationships;
}

function resourceShape(schema) {
  const attributes = schema.properties.attributes ?? { properties: {} };
  if (attributes.properties?.id) throw new Error('a resource has an attribute named id; flattening would lose it');
  return { o: fieldsOf(attributes), j: 1 };
}

function resourceType(schema) {
  const attributes = schema.properties.attributes ?? { properties: {} };
  const relationships = relationshipsOf(schema);
  let extra = '  id: string;\n';
  let tail = '';
  for (const [name, relationship] of Object.entries(relationships)) {
    if (attributes.properties?.[name]) throw new Error(`relationship ${name} collides with an attribute`);
    const model = relationship.model ?? 'IncludedResource';
    const text = `${relationship.description ? `${relationship.description} ` : ''}Present only when the request asked for it with \`include\`.`;
    tail += doc(text, '  ');
    tail += `  ${camel(name)}?: ${relationship.many ? `${model}[]` : `${model} | null`};\n`;
  }
  const body = objectType(attributes, '', extra);
  return tail ? `${body.slice(0, -1)}${tail}}` : body;
}

// --- models.ts ---------------------------------------------------------------

const header = '// Generated by scripts/generate.mjs from openapi/v1.json. Do not edit.\n';
let models = `${header}\n/** A resource from \`included\` whose kind the spec leaves open. */\nexport interface IncludedResource {\n  id: string;\n  [key: string]: unknown;\n}\n`;
const shapes = {};

for (const [name, schema] of Object.entries(schemas)) {
  const model = modelName(name);
  models += `\n${doc(schema.description, '')}`;
  if (isResource(schema)) {
    models += `export interface ${model} ${resourceType(schema)}\n`;
    shapes[model] = resourceShape(schema);
  } else if (schema.type === 'object' && schema.properties) {
    const request = model.endsWith('Params');
    models += `export interface ${model} ${objectType(schema, '', '', request)}\n`;
    shapes[model] = { o: fieldsOf(schema, request) };
  } else {
    models += `export type ${model} = ${tsType(schema)};\n`;
    if (schema.type === 'object') shapes[model] = shapeOf(schema);
  }
}

// --- operations --------------------------------------------------------------

const byOperation = Object.fromEntries(names.map((row) => [row.operation_id, row]));
const operations = [];

function queryOf(operation) {
  const entries = [];
  for (const parameter of operation.parameters ?? []) {
    if (parameter.in !== 'query' || parameter.name === 'page' || parameter.name === 'cursor') continue;
    const wire = parameter.name;
    const schema = parameter.schema.$ref ? schemas[refName(parameter.schema.$ref)] : parameter.schema;
    let key = camel(wire.replace(/^filter\[(.*)\]$/, '$1').replace(/\[\]$/, ''));
    let kind = 's';
    let type = prefixModels(tsType(parameter.schema).replace(/ \| null$/, ''));
    if (wire.includes('<key>')) {
      key = camel(wire.replace(/^filter\[(.*)\.<key>\]$/, '$1'));
      kind = 'map';
      type = 'Record<string, string | number | boolean | string[]>';
    } else if (COMMA_LISTS.has(wire)) {
      kind = 'csv';
      type = 'string[]';
    } else if (typesOf(schema).includes('array')) {
      kind = 'rep';
    } else if (schema.enum?.length === 1 && schema.enum[0] === 'true') {
      kind = 'true';
      type = 'boolean';
    } else if (schema.pattern?.startsWith('^(null|')) {
      type = 'number | string | null';
    } else if (isNumericId(wire, schema)) {
      type = 'number | string';
    }
    entries.push({ key, wire, kind, type, required: Boolean(parameter.required), description: parameter.description });
  }
  if (TAKES_INCLUDE.has(operation.operationId)) {
    entries.push({ key: 'include', wire: 'include', kind: 'csv', type: 'string[]', required: false, description: 'Relationships to return with the resource, by name.' });
  }
  return entries;
}

// An answer that comes in several forms, each with `data` (an event created
// with or without `meta`), is read as one object: a key that only some forms
// have is optional.
function oneAnswer(schema) {
  const forms = schema?.anyOf;
  if (!forms?.every((form) => form.type === 'object' && form.properties?.data)) return schema;
  return {
    type: 'object',
    properties: Object.assign({}, ...forms.map((form) => form.properties)),
    required: forms.map((form) => form.required ?? []).reduce((kept, required) => kept.filter((key) => required.includes(key))),
  };
}

for (const [path, item] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (!operation?.operationId) continue;
    const id = operation.operationId;
    const row = byOperation[id];
    if (!row) throw new Error(`names.json has no row for ${id}`);

    const success = Object.entries(operation.responses)
      .filter(([status]) => status.startsWith('2'))
      .map(([status, response]) => ({ status, schema: oneAnswer(Object.values(response.content ?? {})[0]?.schema ?? null) }));
    // A write that also answers 200 with only `meta` is its dry run; the plain call reads the answer with `data`.
    const answer = success.find((entry) => entry.schema?.properties?.data) ?? success.find((entry) => entry.schema) ?? success[0];
    const schema = answer.schema;

    let result;
    const data = schema?.properties?.data;
    const dataRef = data?.$ref ?? (data?.type === 'array' ? data.items?.$ref : null);
    const metaSchema = schema?.properties?.meta;
    if (!schema) {
      result = { kind: 'none', type: 'void' };
    } else if (dataRef && isResource(schemas[refName(dataRef)])) {
      const model = modelName(refName(dataRef));
      const metaKeys = Object.keys(metaSchema?.properties ?? {});
      const meta = metaSchema?.$ref ? { r: modelName(refName(metaSchema.$ref)) } : metaSchema ? shapeOf(metaSchema) : null;
      const metaType = metaSchema ? tsType(metaSchema, '    ') : null;
      const metaOptional = !(schema.required ?? []).includes('meta');
      if (data.type === 'array') {
        const paging = metaKeys.includes('last_page') ? 'pages' : metaKeys.includes('next_cursor') ? 'cursor' : 'all';
        if (paging === 'all' && metaSchema) {
          result = { kind: 'listWithMeta', model, meta, type: `{ data: M.${model}[]; meta${metaOptional ? '?' : ''}: ${prefixModels(metaType)} }` };
        } else {
          result = { kind: paging, model, type: `List<M.${model}>` };
        }
      } else if (metaSchema && !PAGE_META.some((key) => metaKeys.includes(key))) {
        result = { kind: 'one', model, meta, type: `M.${model} & { meta${metaOptional ? '?' : ''}: ${prefixModels(metaType)} }` };
      } else {
        result = { kind: 'one', model, type: `M.${model}` };
      }
    } else {
      result = { kind: 'document', shape: shapeOf(schema), type: prefixModels(tsType(schema, '  ')) };
    }

    const content = operation.requestBody?.content ?? {};
    const [contentType, media] = Object.entries(content)[0] ?? [];
    let body = null;
    if (media) {
      const multipart = contentType === 'multipart/form-data';
      const ref = media.schema.$ref ? refName(media.schema.$ref) : null;
      body = {
        multipart,
        shape: multipart ? null : ref ? { r: modelName(ref) } : shapeOf(media.schema),
        type: multipart ? 'FormData' : ref ? `M.${modelName(ref)}` : prefixModels(tsType(media.schema, '  ')),
        required: Boolean(operation.requestBody.required) || (media.schema.required?.length ?? 0) > 0 || (ref ? (schemas[ref].required?.length ?? 0) > 0 : false),
      };
    }

    const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((match) => (match[1].endsWith('Id') ? match[1] : `${match[1]}Id`));
    const query = queryOf(operation);
    operations.push({ id, method: method.toUpperCase(), path, row, result, body, pathParams, query, summary: operation.summary, description: operation.description });
  }
}

/** Model names inside a type written for resources.ts, where the models are imported as `M`. */
function prefixModels(type) {
  const known = new Set(Object.keys(schemas).map(modelName));
  return type.replace(/(?<![\w.'"])([A-Z]\w+)(?![\w'"]*:)/g, (match) => (known.has(match) ? `M.${match}` : match));
}

for (const row of names) {
  if (!operations.some((operation) => operation.id === row.operation_id)) {
    throw new Error(`names.json names ${row.operation_id}, which the spec does not have`);
  }
}

// --- ops.ts and resources.ts -------------------------------------------------

const opKey = (id) => camel(id.replace(/^v1\./, '').replace(/[.-]+/g, '_'));
let ops = `${header}import type { OperationSpec, Shape } from '../wire.ts';\n\n`;
ops += `export const SHAPES: Record<string, Shape> = ${JSON.stringify(shapes)};\n\n`;
ops += `/** JSON:API type to the name of the shape that reads it, for resources in \`included\`. */\nexport const INCLUDED: Record<string, string> = ${JSON.stringify(typeToModel)};\n\n`;
ops += 'export const OPS = {\n';
for (const operation of operations) {
  const spec = {
    id: operation.id,
    method: operation.method,
    path: operation.path.replace(/^\/v1/, ''),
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
const numericPathIds = new Set();
for (const schema of Object.values(schemas)) {
  if (!isResource(schema)) continue;
  for (const [wire, property] of Object.entries(schema.properties.attributes?.properties ?? {})) {
    if (isNumericId(wire, property)) numericPathIds.add(camel(wire));
  }
}

const resourceNames = [...new Set(names.map((row) => row.resource))].sort();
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
      console.error(`generate: ${file} is not what the spec, names.json and package.json produce; run node scripts/generate.mjs`);
      stale = true;
    }
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
if (stale) process.exit(1);
if (!check) console.log(`generate: ${operations.length} operations, ${Object.keys(schemas).length} schemas`);
