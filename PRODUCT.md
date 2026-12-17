# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Public users of T3 Code who install T3Pets as an open-source desktop companion on Windows or macOS. They are working in other windows while agents run.

## Product Purpose

Lets a user read and answer T3 Code threads from the desktop without opening T3 Code. Animated pets show thread state and open a mini-chat for replies, approvals and questions.

## Positioning

Floating, always-on-top pets, one per thread, each opening a mini-chat beside it.

## Operating Context

T3 Code must be running locally (or be reachable at a configured server origin). Surfaces: the floating pets, hover preview, mini-chat popover, system tray menu and a settings window.

## Capabilities and Constraints

- Electron app written in TypeScript with plain HTML renderers.
- Stays unobtrusive: it must not steal focus or cover work. This is the constraint to protect above all others.
- By default only threads that need the user are shown; a pet can be kept permanently.
- Pet skins are customizable: uploaded spritesheets, pixelizing, and generation through a T3 Code model.
- The macOS launcher has not been validated on a Mac.

## Brand Commitments

Name: T3Pets.

## Evidence on Hand

`README.md` describes the features. There are no testimonials, user numbers or benchmarks; do not invent any.
