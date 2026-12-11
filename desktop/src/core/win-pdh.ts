/**
 * Windows performance counters (PDH), read inside the app through koffi. Used for GPU usage:
 * the old way ran PowerShell's Get-Counter twice a second, which kept a PowerShell process at
 * ~10 % of a CPU core for as long as a usage key was on screen. Reading PDH directly costs
 * next to nothing and needs no extra process.
 */
type Koffi = typeof import('koffi');

export interface PdhCounter {
  /**
   * Collects a new sample and returns the sum over the instances whose name passes `keep`
   * (all when omitted), or null (no data yet / no such instance).
   */
  sum(keep?: (instance: string) => boolean): number | null;
  close(): void;
}

interface Api {
  open(path: string): PdhCounter | null;
}

let api: Api | null | undefined;

const PDH_MORE_DATA = 0x800007d2;
const PDH_FMT_DOUBLE = 0x00000200;
const PDH_FMT_NOCAP100 = 0x00008000;
const PDH_CSTATUS_VALID_DATA = 0;
const PDH_CSTATUS_NEW_DATA = 1;

function load(): Api | null {
  if (api !== undefined) return api;
  if (process.platform !== 'win32') return (api = null);
  try {
    const koffi = require('koffi') as Koffi;
    const pdh = koffi.load('pdh.dll');
    const PdhOpenQueryW = pdh.func('uint32 __stdcall PdhOpenQueryW(const char16_t *src, uintptr_t user, _Out_ void **query)');
    const PdhAddEnglishCounterW = pdh.func(
      'uint32 __stdcall PdhAddEnglishCounterW(void *query, const char16_t *path, uintptr_t user, _Out_ void **counter)',
    );
    const PdhCollectQueryData = pdh.func('uint32 __stdcall PdhCollectQueryData(void *query)');
    const PdhGetFormattedCounterArrayW = pdh.func(
      'uint32 __stdcall PdhGetFormattedCounterArrayW(void *counter, uint32 format, _Inout_ uint32_t *size, _Out_ uint32_t *count, void *items)',
    );
    const PdhCloseQuery = pdh.func('uint32 __stdcall PdhCloseQuery(void *query)');

    // PDH_FMT_COUNTERVALUE_ITEM_W on 64-bit: { wchar_t *name; { DWORD status; (pad) double value } }
    const ITEM = 24;
    const STATUS_AT = 8;
    const VALUE_AT = 16;

    return (api = {
      open(path) {
        const q: unknown[] = [null];
        if (PdhOpenQueryW(null, 0, q) !== 0) return null;
        const query = q[0];
        const c: unknown[] = [null];
        if (PdhAddEnglishCounterW(query, path, 0, c) !== 0) {
          PdhCloseQuery(query);
          return null;
        }
        const counter = c[0];
        let buf = Buffer.alloc(0);
        let closed = false;
        return {
          sum(keep) {
            if (closed || PdhCollectQueryData(query) !== 0) return null;
            const size = [buf.length];
            const count = [0];
            let rc = PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, size, count, buf.length ? buf : null);
            if (rc === PDH_MORE_DATA) {
              buf = Buffer.alloc(size[0] + ITEM * 16); // a little room for new instances
              size[0] = buf.length;
              rc = PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, size, count, buf);
            }
            if (rc !== 0) return null; // e.g. the first sample of a rate counter has no value yet
            let total = 0;
            let valid = 0;
            // The instance names are stored in the same buffer, after the items.
            const base = BigInt(koffi.address(buf) as unknown as bigint);
            for (let i = 0; i < count[0]; i++) {
              const status = buf.readUInt32LE(i * ITEM + STATUS_AT);
              if (status !== PDH_CSTATUS_VALID_DATA && status !== PDH_CSTATUS_NEW_DATA) continue;
              if (keep) {
                const at = Number(buf.readBigUInt64LE(i * ITEM) - base);
                if (at < 0 || at >= buf.length) continue;
                let end = at;
                while (end + 1 < buf.length && buf.readUInt16LE(end) !== 0) end += 2;
                if (!keep(buf.toString('utf16le', at, end))) continue;
              }
              total += buf.readDoubleLE(i * ITEM + VALUE_AT);
              valid++;
            }
            return valid ? total : null;
          },
          close() {
            if (closed) return;
            closed = true;
            PdhCloseQuery(query);
          },
        };
      },
    });
  } catch {
    return (api = null);
  }
}

/**
 * Opens an English counter path such as `\GPU Engine(*)\Utilization Percentage`. Only a plain
 * "*" works as instance wildcard here; pick the instances with `sum(keep)`.
 */
export function openPdhCounter(path: string): PdhCounter | null {
  return load()?.open(path) ?? null;
}
