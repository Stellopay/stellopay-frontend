import Link from "next/link";
import type { HelpArticle } from "@/lib/help-articles";

interface HelpArticleContentProps {
  article: HelpArticle;
}

/**
 * Renders a Help Center article in the same layout as the hand-written
 * articles on the support pages (title, intro, headed step lists and bullet
 * lists, then links to the relevant part of the app).
 */
export function HelpArticleContent({ article }: HelpArticleContentProps) {
  const headingId = `${article.id}-title`;

  return (
    <article className="max-w-4xl" aria-labelledby={headingId}>
      <h1 id={headingId} className="text-2xl font-semibold text-white mb-6">
        {article.title}
      </h1>

      <div className="space-y-6">
        <p className="text-white text-sm leading-relaxed">{article.intro}</p>

        {article.sections.map((section) => (
          <section key={section.heading}>
            <h3 className="text-lg font-semibold text-white mb-3">
              {section.heading}
            </h3>
            {section.body ? (
              <p className="text-[#E5E5E5] text-sm leading-relaxed mb-2">
                {section.body}
              </p>
            ) : null}
            {section.steps ? (
              <ol className="space-y-2 text-sm text-[#E5E5E5]">
                {section.steps.map((step, index) => (
                  <li key={step} className="flex items-start">
                    <span className="font-semibold mr-2">{index + 1}.</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            ) : null}
            {section.bullets ? (
              <ul className="space-y-2 text-sm text-[#E5E5E5] list-disc pl-5">
                {section.bullets.map((bullet) => (
                  <li key={bullet}>{bullet}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}

        {article.links.length > 0 ? (
          <nav aria-label={`${article.title}: related pages`}>
            <ul className="flex flex-wrap gap-3 text-sm">
              {article.links.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="inline-flex items-center rounded-md border border-[#2D2D2D] px-3 py-1.5 text-white hover:bg-white hover:text-black transition-colors"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
      </div>
    </article>
  );
}
