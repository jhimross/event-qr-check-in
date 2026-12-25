export type Attendee = {
  id: number; token: string; name: string; email: string; company: string; title: string;
  extra: Record<string, string>; checkedInAt: string | null; emailedAt: string | null; emailError: string;
};
export type AttendeeInput = Pick<Attendee, 'name' | 'email' | 'company' | 'title' | 'extra'>;
export type MailJob = { running: boolean; total: number; sent: number; failed: number; error: string };
export type Field = {
  /** 'name', 'email', 'company' or 'title', or the field's own name if it was added. */
  key: string; label: string; builtIn: boolean; type: 'text' | 'select'; options: string[];
  required: boolean; show: boolean; list: boolean;
};
export type Settings = { eventName: string; sheetUrl: string; fields: Field[] };
export const valueOf = (a: Attendee | undefined, f: Field) => (f.builtIn ? a?.[f.key as 'name'] : a?.extra[f.key]) ?? '';

export type PrinterConfig = {
  name: string; label: string; dpi: number;
  /** 'label' (cut to the design), 'custom', or one of the printer's own size names. */
  paper: string; w: number | null; h: number | null; turn: 'auto' | 0 | 90 | 180 | 270;
};

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/api' + url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
      body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Cannot reach the check-in server. Make sure it is still running.', 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && url !== '/login') window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(data?.error ?? 'Something went wrong on the server.', res.status);
  }
  return data as T;
}

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
