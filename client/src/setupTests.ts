// Jest setup for Testing Library (CRA picks up src/setupTests.ts automatically).
import "@testing-library/jest-dom";
import { TextDecoder, TextEncoder } from "util";

// React Router 7 needs these, and jsdom doesn't provide them.
Object.assign(global, { TextEncoder, TextDecoder });
