declare module "pathkit-wasm/bin/pathkit.js" {
  type Enum = { readonly value: number };

  export interface SkPath {
    copy(): SkPath;
    delete(): void;
    setFillType(type: Enum): SkPath;
    op(other: SkPath, op: Enum): SkPath | null;
    stroke(options: { width: number; miter_limit?: number; join?: Enum; cap?: Enum }): SkPath | null;
    transform(...matrix: number[]): SkPath;
    toSVGString(): string;
  }

  export interface PathKit {
    NewPath(): SkPath;
    FromSVGString(d: string): SkPath | null;
    FillType: { WINDING: Enum; EVENODD: Enum };
    PathOp: { UNION: Enum };
    StrokeJoin: { MITER: Enum; ROUND: Enum; BEVEL: Enum };
    StrokeCap: { BUTT: Enum; ROUND: Enum; SQUARE: Enum };
  }

  export default function PathKitInit(options?: { locateFile?: (file: string) => string }): Promise<PathKit>;
}
