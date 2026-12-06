import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopFilePaths, localFileUriPaths } from "../components/desktop-file-paths.ts";

test("recognizes local file-manager clipboard URIs without swallowing accompanying prose", () => {
	assert.deepEqual(localFileUriPaths("x-special/nautilus-clipboard\ncopy\nfile:///home/student/Exam%20notes.txt\nfile:///C:/Study/Questions.docx"),
		["/home/student/Exam notes.txt", "C:\\Study\\Questions.docx"]);
	assert.deepEqual(localFileUriPaths("These notes are relevant.\nfile:///home/student/notes.txt"), []);
	assert.deepEqual(localFileUriPaths("https://example.invalid/file.txt"), []);
});

test("uses the clipboard File bridge for disk paths and leaves staged images to the image handler", () => {
	const document = new File(["hello"], "notes.txt", { type: "text/plain" });
	const image = new File(["image"], "picture.png", { type: "image/png" });
	const virtual = new File(["virtual"], "virtual.txt");
	const transfer = { files: [], items: [document, image, virtual].map(file => ({ kind: "file", type: file.type, getAsFile: () => file })) } as unknown as DataTransfer;
	const native = (file: File) => file === virtual ? "" : `C:\\Study\\${file.name}`;
	assert.deepEqual(desktopFilePaths(transfer, native, true), { paths: ["C:\\Study\\notes.txt"], skipped: 1 });
});
