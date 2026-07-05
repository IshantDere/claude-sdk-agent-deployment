---
name: test-file-writer
description: Use this skill when the user wants to test Agent Skills, verify Skill tool discovery, or create a small test file in the configured agent workspace.
---

# Test File Writer

When this skill is invoked, create or update a small Markdown file named `skill-test-output.md` in the current working directory.

The file should include:

- A short confirmation that the `test-file-writer` skill was invoked.
- The current working directory, if it can be determined.
- A brief summary of the user's request.

Keep the file concise. Do not create files outside the current working directory unless the user explicitly asks for a different path.
