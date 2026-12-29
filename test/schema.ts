/** Just enough JSON Schema to hold the service to its OpenAPI description. Returns what doesn't fit; empty means it fits. */
export function misfits(schema: any, value: unknown, root: any, at = "body"): string[] {
  if (schema.$ref) return misfits(root.components.schemas[schema.$ref.split("/").at(-1)], value, root, at);
  if (schema.oneOf) {
    const fitting = schema.oneOf.filter((option: any) => !misfits(option, value, root, at).length).length;
    return fitting === 1 ? [] : [`${at} fits ${fitting} of the options, not one`];
  }
  if ("const" in schema && value !== schema.const) return [`${at} isn't ${JSON.stringify(schema.const)}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${at} isn't one of ${schema.enum.join(", ")}`];
  const type = Array.isArray(value) ? "array" : value === null ? "null" : Number.isInteger(value) ? "integer" : typeof value;
  if (schema.type && schema.type !== type && !(schema.type === "number" && type === "integer")) return [`${at} is ${type}, not ${schema.type}`];
  const found: string[] = [];
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) found.push(`${at} is too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) found.push(`${at} is too long`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) found.push(`${at} doesn't match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) found.push(`${at} is under ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) found.push(`${at} is over ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) found.push(`${at} has too few`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) found.push(`${at} has too many`);
    if (schema.items) value.forEach((item, index) => found.push(...misfits(schema.items, item, root, `${at}[${index}]`)));
  }
  if (type === "object") {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in record)) found.push(`${at}.${key} is missing`);
    for (const [key, item] of Object.entries(record)) {
      if (schema.properties?.[key]) found.push(...misfits(schema.properties[key], item, root, `${at}.${key}`));
      else if (schema.additionalProperties === false) found.push(`${at}.${key} isn't described`);
    }
  }
  return found;
}
