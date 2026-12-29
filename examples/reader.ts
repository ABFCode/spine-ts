// A reader for the browser: chapters, links, notes, highlights, and the place where someone stopped.
import { isPlace, type Book, type Bookmark, type Chapter, type Place } from '@abfcode/spine'
import { elementAt, spanOfRange } from '@abfcode/spine/dom'

export class Reader {
  /** To store as JSON, with the book. */
  readonly highlights: Bookmark[] = []
  chapter: Chapter

  /** `page`: the element that chapters go into. `showNote` gets the HTML of a note whose number was clicked. */
  constructor(readonly book: Book, readonly page: HTMLElement, private readonly showNote: (html: string) => void) {
    this.chapter = book.chapters[0]
    page.addEventListener('click', (event) => this.click(event))
  }

  /** Shows the chapter of a place, and scrolls to it: `goTo(chapter.own.start)`, `goTo(hit.start)`. */
  goTo(place: Place): void {
    this.chapter = this.book.chapterAt(place)
    // the words of a highlight may be gone from a new edition
    const marks = this.highlights.flatMap((highlight) => this.book.locate(highlight) ?? [])
    this.page.innerHTML = this.book.html(this.chapter.own, { marks })
    elementAt(this.page, place)?.scrollIntoView()
  }

  /** The next chapter, or the one before with -1. */
  turn(by: 1 | -1 = 1): void {
    const next = this.book.chapters[this.book.chapters.indexOf(this.chapter) + by]
    if (next) this.goTo(next.own.start)
  }

  private click(event: Event): void {
    const link = (event.target as Element).closest<HTMLElement>('[data-href]')
    const target = link && this.book.targetOf(link.dataset.href!)
    if (!target) return // no link, or one that the browser follows
    event.preventDefault()
    if (link.dataset.note !== undefined) this.showNote(this.book.html(target))
    else this.goTo(target.start)
  }

  /** Keeps what is selected. */
  highlight(selection: Selection | null = getSelection()): void {
    const span = selection?.rangeCount ? spanOfRange(selection.getRangeAt(0)) : undefined
    if (!span) return
    this.highlights.push(this.book.bookmark(span))
    this.goTo(span.start)
  }

  /** Where the top of the window is: store it, and `open` there the next time. */
  position(): Bookmark {
    const blocks = [...this.page.querySelectorAll<HTMLElement>('[data-place]')]
    const top = blocks.find((block) => block.getBoundingClientRect().bottom > 0)?.dataset.place
    return this.book.bookmark(isPlace(top) ? top : this.chapter.own.start)
  }

  open(position: Bookmark): void {
    this.goTo(this.book.locate(position)?.start ?? this.book.placeAt(position.progress))
  }
}
