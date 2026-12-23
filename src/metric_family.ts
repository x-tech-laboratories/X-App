// Metric families: metrics recorded one per dynamic item, such as folder_<name>_gb or fs_<name>_used_pct, found by a
// name prefix and suffix, so a monitor can count them and a page can draw one card item per key from the same scan.

// The part of a metric record a scan reads.
export interface NamedValue {
  readonly metric_name: string;
  readonly value: number;
}

// One family a card item takes a field from, such as { name: "used", prefix: "fs_", suffix: "_used_pct" }.
export interface MetricFamilyField {
  name: string;
  prefix?: string;
  suffix?: string;
}

export interface MetricFamilySpec {
  metrics_prefix?: string;
  metrics_suffix?: string;
  metrics_exclude?: readonly string[];
  fields?: readonly MetricFamilyField[];
}

// Each matching metric's latest value under its name with the prefix and suffix taken off, in the order given.
export function scan_metric_family(records: Iterable<NamedValue>, prefix: string, suffix: string, exclude: ReadonlySet<string> = new Set()): Map<string, number> {
  const latest = new Map<string, number>();
  for (const record of records) {
    const name = record.metric_name;
    if (exclude.has(name)) continue;
    if (prefix && !name.startsWith(prefix)) continue;
    if (suffix && !name.endsWith(suffix)) continue;
    let key = name;
    if (prefix) key = key.slice(prefix.length);
    if (suffix && key.endsWith(suffix)) key = key.slice(0, key.length - suffix.length);
    latest.set(key, record.value);
  }
  return latest;
}

// One item per key, sorted by key: with fields, several families merged into { key, <field name>: value }, else { key, value }.
export function metric_family_items(records: readonly NamedValue[], spec: MetricFamilySpec): Record<string, unknown>[] {
  const exclude = new Set(spec.metrics_exclude ?? []);
  let items: Record<string, unknown>[];
  if (spec.fields && spec.fields.length > 0) {
    const merged = new Map<string, Record<string, unknown>>();
    for (const field of spec.fields) {
      for (const [key, value] of scan_metric_family(records, field.prefix ?? "", field.suffix ?? "", exclude)) {
        if (!merged.has(key)) merged.set(key, { key });
        merged.get(key)![field.name] = value;
      }
    }
    items = [...merged.values()];
  } else {
    items = [...scan_metric_family(records, spec.metrics_prefix ?? "", spec.metrics_suffix ?? "", exclude)].map(([key, value]) => ({ key, value }));
  }
  return items.sort((first, second) => (String(first.key) < String(second.key) ? -1 : String(first.key) > String(second.key) ? 1 : 0));
}
