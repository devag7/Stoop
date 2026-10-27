import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { edition } from './edition';

/** The public pages exist only on the hosted edition; elsewhere they are not found. */
export async function requireCloud(): Promise<void> {
  await connection();
  if (edition() !== 'cloud') notFound();
}
