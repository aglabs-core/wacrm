import type { Contact } from "@/types";
import { firstName } from "@/aglabs/broadcasts/first-name"; // AG LABS

export const CONTACT_VARIABLE_FIELDS = ["first_name", "name", "phone", "email", "company"] as const;

export type ContactVariableField = (typeof CONTACT_VARIABLE_FIELDS)[number];

export function isContactVariableField(value: string): value is ContactVariableField {
  return (CONTACT_VARIABLE_FIELDS as readonly string[]).includes(value);
}

export function contactVariableValue(
  contact: Pick<Contact, Exclude<ContactVariableField, "first_name">>,
  field: string,
): string | undefined {
  if (!isContactVariableField(field)) return undefined;
  if (field === "first_name") return firstName(contact.name); // AG LABS
  return contact[field] ?? undefined;
}
