import {
  listThreads,
  readThreadContext,
  readThreadMessages,
  relatedThreads,
  searchThreads
} from "./codexData.mjs";

export function createToolHandlers(defaultOptions = {}) {
  const merge = (args = {}) => ({ ...defaultOptions, ...args });
  return {
    list_threads: (args) => listThreads(merge(args)),
    search_threads: (args) => searchThreads(merge(args)),
    read_thread_context: (args) => readThreadContext(merge(args)),
    read_thread_messages: (args) => readThreadMessages(merge(args)),
    related_threads: (args) => relatedThreads(merge(args))
  };
}

export function asMcpResult(value) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

export function asMcpError(error) {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error)
      }
    ]
  };
}
