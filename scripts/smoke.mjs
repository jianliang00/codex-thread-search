import { searchThreads } from "../src/codexData.mjs";

for (const query of ["天气", "远程桌面"]) {
  const results = await searchThreads({ query, limit: 3 });
  console.log(
    query,
    JSON.stringify(
      results.map((thread) => ({
        id: thread.id,
        title: thread.title,
        matchedFields: thread.matchedFields
      })),
      null,
      2
    )
  );
}
