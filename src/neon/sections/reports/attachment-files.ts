import {
  encodeBase64,
  ISSUE_ATTACHMENT_MAX_BYTES,
  ISSUE_ATTACHMENT_MAX_COUNT,
  ISSUE_ATTACHMENT_NAME_MAX_LENGTH,
  sniffImageType,
} from '../../../domain/reports/issue-attachments'
import type { ReportAttachment } from '../../../services/issue-report-api'

/** «Hasta 3 imágenes de 2 MB: PNG, JPEG, WebP o GIF.» */
export const ATTACHMENT_LIMITS = `Hasta ${ISSUE_ATTACHMENT_MAX_COUNT} imágenes de ${ISSUE_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB: PNG, JPEG, WebP o GIF.`

/**
 * What the file really is, from its first bytes: a renamed image declares the type of its
 * extension. Empty when it is not an image. An unreadable file keeps its declared type and
 * fails when it is sent.
 */
export async function readImageType(file: File): Promise<string> {
  try {
    return sniffImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer())) ?? ''
  } catch {
    return file.type
  }
}

/** Shortens a name the server would reject, keeping its extension. */
function fitName(name: string): string {
  if (name.length <= ISSUE_ATTACHMENT_NAME_MAX_LENGTH) return name
  const extension = /\.\w{1,8}$/.exec(name)?.[0] ?? ''
  return name.slice(0, ISSUE_ATTACHMENT_NAME_MAX_LENGTH - extension.length) + extension
}

/** A chosen file as the attachment the payload carries (base64 inside the JSON). */
export async function encodeAttachmentFile(file: File): Promise<ReportAttachment> {
  return {
    name: fitName(file.name),
    contentType: await readImageType(file),
    data: encodeBase64(new Uint8Array(await file.arrayBuffer())),
  }
}

/** Classes of a multi-line field that grows with its text (no observer, no animation). */
export const TEXTAREA_CLASS =
  'bg-panel border-ctrl-line text-text outline-accent rounded-field field-sizing-content max-h-[12lh] w-full resize-none border px-group py-sibling text-[16px] leading-normal focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60'
