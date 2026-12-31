## ADDED Requirements

### Requirement: Durable provider logout
The local account Worker SHALL durably record the current session for cleanup when it commits a game sign-out, profile deletion or direct provider sign-out. It SHALL distinguish pending provider cleanup from confirmed absence.

#### Scenario: Provider refuses deletion
- **WHEN** game access ends and the provider session still exists
- **THEN** the response indicates pending cleanup, game access remains denied and server recovery can finish without the browser cookie

#### Scenario: Response lost
- **WHEN** a committed logout loses its response or acknowledgement
- **THEN** repeating server cleanup safely converges on an absent provider session and preserves any profile tombstone and unrelated sessions
