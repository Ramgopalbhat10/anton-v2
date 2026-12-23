import { createContext } from 'react';

export const SessionId = createContext('');
/** Base URL of the agent conversation serving this thread's attachments (e.g. `/api/agents/coder/<id>`). */
export const ConversationUrl = createContext('');
