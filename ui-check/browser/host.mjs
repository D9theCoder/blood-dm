// Native messaging host of the lab: tells the extension where the stand-in is.
import fs from "node:fs";
const place = fs.readFileSync(new URL("./place.json", import.meta.url));
let input = Buffer.alloc(0);
process.stdin.on("data", (part) => {
  input = Buffer.concat([input, part]);
  while (input.length >= 4 && input.length >= 4 + input.readUInt32LE(0)) {
    input = input.subarray(4 + input.readUInt32LE(0));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(place.length);
    process.stdout.write(Buffer.concat([size, place]));
  }
});
process.stdin.on("end", () => process.exit(0));
