`tricky-deflate.json`: short DEFLATE streams that are broken, or strange but right, collected from
the tests of [zlib](https://github.com/madler/zlib) (`test/infcover.c`, © Jean-loup Gailly and Mark
Adler, zlib license) and [Go](https://github.com/golang/go) (`src/compress/flate/flate_test.go`,
© The Go Authors, BSD 3-clause license). Each has its name, its bytes, and what zlib makes of it: the
bytes, `#` and how many there are, or `null` where it refuses.
