import { defineHead } from 'void';
import { pageHead } from '../src/head.ts';

export const head = defineHead(() => pageHead('/', 'fate', 'A modern data client for the web.'));
