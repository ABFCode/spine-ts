// A reader for the browser: chapters, links, notes, highlights in colours, and the place where someone stopped.
import type { Book, Bookmark, Chapter, Place, Span } from '@abfcode/spine'
import { elementAt, placeOfPoint, rangeOfSpan, spanOfRange } from '@abfcode/spine/dom'

export interface Highlight {
  words: Bookmark
  color: string
}

export class Reader {
  /** To store as JSON, with the book. */
  readonly highlights: Highlight[] = []
  chapter: Chapter

  /** `page`: the element that chapters go into. `showNote` gets the HTML of a note whose number was clicked. */
  constructor(readonly book: Book, readonly page: HTMLElement, private readonly showNote: (html: string) => void) {
    this.chapter = book.chapters[0]
    page.addEventListener('click', (event) => this.follow(event))
    // links inside the book have no address, so a browser does nothing on Enter
    page.addEventListener('keydown', (event) => event.key === 'Enter' && this.follow(event))
  }

  /** Shows the chapter of a place, and scrolls to it, to the line: `goTo(chapter.own.start)`, `goTo(hit.start)`. */
  goTo(place: Place): void {
    this.chapter = this.book.chapterAt(place)
    const marks: { span: Span; color: string }[] = []
    for (const { words, color } of this.highlights) {
      const span = this.book.locate(words) // its words may be gone from a new edition
      if (span) marks.push({ span, color })
    }
    this.page.innerHTML = this.book.html(this.chapter.own, { marks: marks.map(({ span }) => span) })
    // each mark says which of the list it is of: `0`, or `0 2` where two overlap
    for (const mark of this.page.querySelectorAll<HTMLElement>('mark')) mark.style.backgroundColor = marks[Number(mark.dataset.mark!.split(' ').pop())].color
    const line = rangeOfSpan(this.page, { start: place, end: place })?.startContainer
    // a picture has no line
    ;(line?.nodeType === 3 ? line.parentElement : elementAt(this.page, place))?.scrollIntoView()
  }

  /** The next chapter, or the one before with -1. */
  turn(by: 1 | -1 = 1): void {
    const { chapters } = this.book
    let at = chapters.indexOf(this.chapter) + by
    // a part may begin where its first chapter does, and has nothing of its own to show
    while (chapters[at] && chapters[at].own.start === chapters[at].own.end) at += by
    if (chapters[at]) this.goTo(chapters[at].own.start)
  }

  private follow(event: Event): void {
    const link = (event.target as Element).closest<HTMLElement>('[data-href]')
    const target = link && this.book.targetOf(link.dataset.href!)
    if (!target) return // no link, or one that the browser follows
    event.preventDefault()
    const note = link.dataset.noteLink === undefined ? '' : this.book.html(target) // '' if the book does not have it
    if (note) this.showNote(note)
    else this.goTo(target.start)
  }

  /** Keeps what is selected. */
  highlight(color: string, selection: Selection | null = getSelection()): void {
    const span = selection?.rangeCount ? spanOfRange(selection.getRangeAt(0)) : undefined
    if (!span) return
    this.highlights.push({ words: this.book.bookmark(span), color })
    this.goTo(span.start)
  }

  /** The first words that can be seen: store them, and `open` there the next time, whatever the size of the letters is then. */
  position(): Bookmark {
    const { left } = this.page.getBoundingClientRect()
    const top = document.caretPositionFromPoint?.(left + 20, 20)
    const place = top && this.page.contains(top.offsetNode) ? placeOfPoint(top.offsetNode, top.offset) : undefined
    return this.book.bookmark(place ?? this.chapter.own.start)
  }

  open(position: Bookmark): void {
    this.goTo(this.book.locate(position)?.start ?? this.book.placeAt(position.progress))
  }
}
