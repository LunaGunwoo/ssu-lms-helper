import { beforeEach } from 'vitest';
import { setDebugEnabled } from '../src/logging';

// Existing reporter tests verify their detailed diagnostic contract.
beforeEach(() => setDebugEnabled(true));
