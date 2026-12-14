import {beforeEach, afterEach} from 'vitest';
import {installAccountEntry} from '@src/enterprise/accountEntry';
import {sampleEntry} from '../../../test/fixtures/account-entry';
beforeEach(()=>installAccountEntry(sampleEntry));
afterEach(()=>installAccountEntry(undefined));
