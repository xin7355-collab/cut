/** 就地做的快速傅立葉轉換（長度是 2 的次方）。 */
export function fft(re: Float32Array, im: Float32Array): void {
  const size = re.length;
  for (let index = 1, swap = 0; index < size; index += 1) {
    let bit = size >> 1;
    for (; swap & bit; bit >>= 1) swap ^= bit;
    swap ^= bit;
    if (index < swap) {
      [re[index], re[swap]] = [re[swap]!, re[index]!];
      [im[index], im[swap]] = [im[swap]!, im[index]!];
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const half = length >> 1;
    const stepRe = Math.cos((2 * Math.PI) / length);
    const stepIm = -Math.sin((2 * Math.PI) / length);
    for (let start = 0; start < size; start += length) {
      let [turnRe, turnIm] = [1, 0];
      for (let index = start; index < start + half; index += 1) {
        const other = index + half;
        const oddRe = re[other]! * turnRe - im[other]! * turnIm;
        const oddIm = re[other]! * turnIm + im[other]! * turnRe;
        re[other] = re[index]! - oddRe;
        im[other] = im[index]! - oddIm;
        re[index]! += oddRe;
        im[index]! += oddIm;
        [turnRe, turnIm] = [turnRe * stepRe - turnIm * stepIm, turnRe * stepIm + turnIm * stepRe];
      }
    }
  }
}
